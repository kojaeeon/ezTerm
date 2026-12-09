//! Bounded UTF-8 text comparison. The model contains only text, never HTML.
use serde::Serialize;
use similar::{Algorithm, ChangeTag, DiffTag, TextDiff};
use std::borrow::Cow;
use std::time::{Duration, Instant};
use unicode_segmentation::UnicodeSegmentation;

pub const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_LINES: usize = 12_000;
const MAX_LINE_BYTES: usize = 32 * 1024;
const INLINE_FILE_BYTES: usize = 512 * 1024;
const INLINE_LINE_BYTES: usize = 2 * 1024;
const INLINE_MAX_REPLACEMENTS: usize = 500;
const LINE_DEADLINE: Duration = Duration::from_millis(850);
const INLINE_DEADLINE: Duration = Duration::from_millis(250);

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    rows: Vec<AlignedRow>,
    added: usize,
    deleted: usize,
    modified: usize,
    left: FileMeta,
    right: FileMeta,
    inline_detail: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileMeta {
    path: String,
    bytes: usize,
    line_count: usize,
    has_bom: bool,
    line_endings: LineEndings,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum LineEndings {
    Lf,
    Crlf,
    Mixed,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Ending {
    Lf,
    Crlf,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum RowKind {
    Equal,
    Replace,
    Delete,
    Insert,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct AlignedRow {
    kind: RowKind,
    left: Option<Line>,
    right: Option<Line>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct Line {
    number: usize,
    segments: Vec<Part>,
    ending: Ending,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct Part {
    text: String,
    changed: bool,
}

struct SourceLine<'a> {
    key: Cow<'a, str>,
    text: &'a str,
    ending: Ending,
}

fn decode(bytes: &[u8]) -> Result<(&str, bool), &'static str> {
    if bytes.len() > MAX_BYTES {
        return Err("텍스트 비교는 파일당 최대 2 MiB입니다.");
    }
    let bom = b"\xef\xbb\xbf";
    let normalized = std::str::from_utf8(bytes.strip_prefix(bom).unwrap_or(bytes))
        .map_err(|_| "UTF-8 텍스트 파일만 비교할 수 있습니다.")?;
    if normalized
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
    {
        return Err("바이너리 또는 제어 문자가 들어 있는 파일은 비교할 수 없습니다.");
    }
    Ok((normalized, bytes.starts_with(bom)))
}

fn lines(
    text: &str,
    ignore_line_endings: bool,
) -> Result<(Vec<SourceLine<'_>>, LineEndings), &'static str> {
    let mut result = Vec::new();
    let mut saw_crlf = false;
    let mut saw_lf = false;
    for raw in text.split_inclusive('\n') {
        if result.len() >= MAX_LINES {
            return Err("텍스트 비교는 파일당 최대 12,000줄입니다.");
        }
        let (text, ending) = if let Some(without) = raw.strip_suffix("\r\n") {
            saw_crlf = true;
            (without, Ending::Crlf)
        } else if let Some(without) = raw.strip_suffix('\n') {
            saw_lf = true;
            (without, Ending::Lf)
        } else {
            (raw, Ending::None)
        };
        if text.len() > MAX_LINE_BYTES {
            return Err("한 줄이 32 KiB를 넘는 텍스트는 비교할 수 없습니다.");
        }
        // Ignore only the CR in a CRLF terminator. Lone CR and a missing final
        // newline remain substantive differences.
        let key = if ignore_line_endings && ending == Ending::Crlf {
            Cow::Owned(format!("{text}\n"))
        } else {
            Cow::Borrowed(raw)
        };
        result.push(SourceLine { key, text, ending });
    }
    let eol = match (saw_lf, saw_crlf) {
        (true, true) => LineEndings::Mixed,
        (true, false) => LineEndings::Lf,
        (false, true) => LineEndings::Crlf,
        (false, false) => LineEndings::None,
    };
    Ok((result, eol))
}

fn whole(line: &SourceLine<'_>, changed: bool) -> Vec<Part> {
    vec![Part {
        text: line.text.to_owned(),
        changed,
    }]
}

fn as_line(line: &SourceLine<'_>, index: usize, segments: Vec<Part>) -> Line {
    Line {
        number: index + 1,
        ending: line.ending,
        segments,
    }
}

fn push_part(parts: &mut Vec<Part>, text: &str, changed: bool) {
    if let Some(last) = parts.last_mut()
        && last.changed == changed
    {
        last.text.push_str(text);
    } else {
        parts.push(Part {
            text: text.to_owned(),
            changed,
        });
    }
}

fn inline(old: &str, new: &str, deadline: Instant) -> Option<(Vec<Part>, Vec<Part>)> {
    if Instant::now() >= deadline {
        return None;
    }
    let old_parts = old.graphemes(true).collect::<Vec<_>>();
    let new_parts = new.graphemes(true).collect::<Vec<_>>();
    let diff = TextDiff::configure()
        .algorithm(Algorithm::Myers)
        .deadline(deadline)
        .diff_slices(&old_parts, &new_parts);
    if Instant::now() >= deadline {
        return None;
    }
    let mut left = Vec::new();
    let mut right = Vec::new();
    for piece in diff.iter_all_changes() {
        match piece.tag() {
            ChangeTag::Equal => {
                push_part(&mut left, piece.value(), false);
                push_part(&mut right, piece.value(), false);
            }
            ChangeTag::Delete => push_part(&mut left, piece.value(), true),
            ChangeTag::Insert => push_part(&mut right, piece.value(), true),
        }
    }
    Some((left, right))
}

pub fn compare(
    local_path: String,
    local: Vec<u8>,
    remote_path: String,
    remote: Vec<u8>,
    ignore_line_endings: bool,
) -> Result<Comparison, &'static str> {
    let (old_text, old_bom) = decode(&local)?;
    let (new_text, new_bom) = decode(&remote)?;
    let (old, old_endings) = lines(old_text, ignore_line_endings)?;
    let (new, new_endings) = lines(new_text, ignore_line_endings)?;
    let old_keys = old.iter().map(|line| line.key.as_ref()).collect::<Vec<_>>();
    let new_keys = new.iter().map(|line| line.key.as_ref()).collect::<Vec<_>>();
    let deadline = Instant::now() + LINE_DEADLINE;
    let diff = TextDiff::configure()
        .algorithm(Algorithm::Patience)
        .deadline(deadline)
        .diff_slices(&old_keys, &new_keys);
    // Similar can provide a coarse result after a deadline. Do not claim that
    // a coarse, timed-out line alignment is a trustworthy comparison.
    if Instant::now() >= deadline {
        return Err("텍스트 비교 시간이 초과되었습니다. 더 작은 파일로 다시 시도하세요.");
    }
    let mut inline_detail = local.len() <= INLINE_FILE_BYTES && remote.len() <= INLINE_FILE_BYTES;
    let inline_deadline = Instant::now() + INLINE_DEADLINE;
    let mut compared_inline = 0;
    let mut result = Comparison {
        rows: Vec::with_capacity(old.len().max(new.len())),
        added: 0,
        deleted: 0,
        modified: 0,
        left: FileMeta {
            path: local_path,
            bytes: local.len(),
            line_count: old.len(),
            has_bom: old_bom,
            line_endings: old_endings,
        },
        right: FileMeta {
            path: remote_path,
            bytes: remote.len(),
            line_count: new.len(),
            has_bom: new_bom,
            line_endings: new_endings,
        },
        inline_detail: false,
    };
    for op in diff.ops() {
        let (tag, left_range, right_range) = op.as_tag_tuple();
        let len = left_range.len().max(right_range.len());
        for i in 0..len {
            let left = (i < left_range.len()).then(|| left_range.start + i);
            let right = (i < right_range.len()).then(|| right_range.start + i);
            let row = match (left, right) {
                (Some(a), Some(b)) if tag == DiffTag::Equal => AlignedRow {
                    kind: RowKind::Equal,
                    left: Some(as_line(&old[a], a, whole(&old[a], false))),
                    right: Some(as_line(&new[b], b, whole(&new[b], false))),
                },
                (Some(a), Some(b)) => {
                    result.modified += 1;
                    let (left_line, right_line) = (&old[a], &new[b]);
                    let (left, right) = if left_line.text == right_line.text {
                        // Strict line terminator-only edit: expose it as ending
                        // metadata instead of coloring otherwise identical text.
                        (whole(left_line, false), whole(right_line, false))
                    } else {
                        let highlight = if inline_detail
                            && compared_inline < INLINE_MAX_REPLACEMENTS
                            && left_line.text.len() <= INLINE_LINE_BYTES
                            && right_line.text.len() <= INLINE_LINE_BYTES
                        {
                            compared_inline += 1;
                            inline(left_line.text, right_line.text, inline_deadline)
                        } else {
                            None
                        };
                        highlight.unwrap_or_else(|| {
                            inline_detail = false;
                            (whole(left_line, true), whole(right_line, true))
                        })
                    };
                    AlignedRow {
                        kind: RowKind::Replace,
                        left: Some(as_line(left_line, a, left)),
                        right: Some(as_line(right_line, b, right)),
                    }
                }
                (Some(a), None) => {
                    result.deleted += 1;
                    AlignedRow {
                        kind: RowKind::Delete,
                        left: Some(as_line(&old[a], a, whole(&old[a], true))),
                        right: None,
                    }
                }
                (None, Some(b)) => {
                    result.added += 1;
                    AlignedRow {
                        kind: RowKind::Insert,
                        left: None,
                        right: Some(as_line(&new[b], b, whole(&new[b], true))),
                    }
                }
                (None, None) => unreachable!("at least one side has a line"),
            };
            result.rows.push(row);
        }
    }
    result.inline_detail = inline_detail;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn diff(old: &str, new: &str, normalize: bool) -> Comparison {
        compare(
            "local".into(),
            old.as_bytes().to_vec(),
            "/remote".into(),
            new.as_bytes().to_vec(),
            normalize,
        )
        .unwrap()
    }

    #[test]
    fn bom_utf8_crlf_and_final_line_terminator() {
        let ignored = diff("\u{feff}한글\r\n끝\r\n", "한글\n끝\n", true);
        assert!(ignored.left.has_bom);
        assert!(!ignored.right.has_bom);
        assert_eq!(ignored.left.bytes, 16);
        assert_eq!(ignored.left.line_endings, LineEndings::Crlf);
        assert_eq!(ignored.right.line_endings, LineEndings::Lf);
        assert_eq!(ignored.modified, 0);
        assert!(ignored.rows.iter().all(|r| r.kind == RowKind::Equal));
        let exact = diff("한글\r\n끝\r\n", "한글\n끝\n", false);
        assert_eq!(exact.modified, 2);
        assert_eq!(exact.rows[0].left.as_ref().unwrap().ending, Ending::Crlf);
        assert!(!exact.rows[0].left.as_ref().unwrap().segments[0].changed);
        let final_end = diff("한글\n끝\r\n", "한글\n끝", true);
        assert_eq!(final_end.modified, 1);
        assert_eq!(final_end.left.line_endings, LineEndings::Mixed);
        assert_eq!(
            final_end.rows[1].right.as_ref().unwrap().ending,
            Ending::None
        );
        assert_eq!(diff("a\rb", "ab", true).modified, 1);
    }

    #[test]
    fn line_numbers_counts_and_grapheme_segments_reproduce_both_sources() {
        let result = diff(
            "same\n색 👩🏻\nanchor\nremove\nfooter\n",
            "same\n색 👩🏽\nanchor\nfooter\nadd\n",
            false,
        );
        assert_eq!((result.added, result.deleted, result.modified), (1, 1, 1));
        let replaced = &result.rows[1];
        assert_eq!(replaced.kind, RowKind::Replace);
        assert_eq!(replaced.left.as_ref().unwrap().number, 2);
        assert_eq!(
            replaced.left.as_ref().unwrap().segments[0],
            Part {
                text: "색 ".into(),
                changed: false
            }
        );
        assert_eq!(
            replaced.right.as_ref().unwrap().segments[1],
            Part {
                text: "👩🏽".into(),
                changed: true
            }
        );
        assert!(result.rows[3].right.is_none());
        assert!(result.rows[5].left.is_none());
        assert_eq!(result.rows[5].right.as_ref().unwrap().number, 5);
    }

    #[test]
    fn empty_insert_delete_and_literal_markup_stay_text() {
        assert!(diff("", "", true).rows.is_empty());
        assert_eq!(diff("", "\n", false).added, 1);
        assert_eq!(diff("old\n", "", false).deleted, 1);
        let markup = diff("<img onerror=a>\n", "<img onerror=b>\n", true);
        let line = markup.rows[0].right.as_ref().unwrap();
        assert_eq!(
            line.segments
                .iter()
                .map(|s| s.text.as_str())
                .collect::<String>(),
            "<img onerror=b>"
        );
    }

    #[test]
    fn rejects_oversized_non_utf8_and_control_payloads_and_bounds_inline_detail() {
        let compare_input = |left: Vec<u8>| compare("a".into(), left, "b".into(), vec![], true);
        assert!(compare_input(vec![0xff]).unwrap_err().contains("UTF-8"));
        assert!(compare_input(vec![b'a', 0]).unwrap_err().contains("제어"));
        assert!(
            compare_input(vec![b'x'; MAX_BYTES + 1])
                .unwrap_err()
                .contains("2 MiB")
        );
        assert!(
            compare_input(vec![b'\n'; MAX_LINES + 1])
                .unwrap_err()
                .contains("12,000")
        );
        assert!(
            compare_input(vec![b'x'; MAX_LINE_BYTES + 1])
                .unwrap_err()
                .contains("32 KiB")
        );
        let bounded = diff(&"a".repeat(INLINE_LINE_BYTES + 1), "b", true);
        assert!(!bounded.inline_detail);
        assert_eq!(bounded.modified, 1);
    }
}
