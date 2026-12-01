//! Extract local archives into a newly created directory.
use sevenz_rust2::{ArchiveReader, Password};
use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Component, Path, PathBuf},
};
use zip::ZipArchive;

fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message.into())
}

fn is_seven_zip(source: &Path) -> io::Result<bool> {
    if !source.is_absolute() || !source.is_file() {
        return Err(invalid("압축 파일 경로를 확인하세요."));
    }
    match source
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("7z") => Ok(true),
        Some("zip" | "jar" | "war" | "ear") => Ok(false),
        _ => Err(invalid("지원하지 않는 압축 형식입니다.")),
    }
}

pub fn destination(source: &Path, parent: Option<&Path>) -> io::Result<PathBuf> {
    is_seven_zip(source)?;
    let parent = parent
        .or_else(|| source.parent())
        .filter(|path| path.is_absolute() && path.is_dir())
        .ok_or_else(|| invalid("해제할 상위 폴더를 확인하세요."))?;
    let stem = source
        .file_stem()
        .and_then(|name| name.to_str())
        .ok_or_else(|| invalid("압축 파일 이름을 읽을 수 없습니다."))?;
    let stem = stem.trim_end_matches(['.', ' ']);
    let stem = if safe_name(stem) {
        stem
    } else {
        "압축 해제"
    };
    for number in 1..=10_000 {
        let candidate = if number == 1 {
            parent.join(stem)
        } else {
            parent.join(format!("{stem} ({number})"))
        };
        match fs::symlink_metadata(&candidate) {
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(candidate),
            Err(error) => return Err(error),
        }
    }
    Err(invalid("사용할 수 있는 해제 폴더 이름을 찾지 못했습니다."))
}

pub fn extract(source: &Path, destination: &Path) -> io::Result<PathBuf> {
    let seven_zip = is_seven_zip(source)?;
    let parent = destination
        .parent()
        .filter(|path| path.is_absolute())
        .ok_or_else(|| invalid("해제 위치의 전체 경로를 입력하세요."))?;
    let name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| safe_name(name))
        .ok_or_else(|| invalid("해제 폴더 이름을 확인하세요."))?;
    let output = fs::canonicalize(parent)?.join(name);
    fs::create_dir(&output).map_err(|error| {
        if error.kind() == io::ErrorKind::AlreadyExists {
            invalid("해제 위치가 이미 존재합니다. 새 폴더 이름을 입력하세요.")
        } else {
            error
        }
    })?;

    let result = if seven_zip {
        extract_7z(source, &output)
    } else {
        extract_zip(source, &output)
    };
    if let Err(error) = result {
        if let Err(cleanup) = fs::remove_dir_all(&output) {
            return Err(io::Error::other(format!(
                "{error} (해제 폴더 정리 실패: {cleanup})"
            )));
        }
        return Err(error);
    }
    Ok(output)
}

// Reject Windows device aliases and alternate streams even on other hosts.
fn safe_name(name: &str) -> bool {
    if name.is_empty()
        || name.ends_with(['.', ' '])
        || name
            .chars()
            .any(|ch| ch.is_control() || "<>:\\\"/|?*".contains(ch))
    {
        return false;
    }
    let device = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !(matches!(
        device.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || device
        .strip_prefix("COM")
        .or_else(|| device.strip_prefix("LPT"))
        .is_some_and(|suffix| {
            matches!(
                suffix,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        }))
}

fn write_entry(root: &Path, name: &str, directory: bool, data: &mut dyn Read) -> io::Result<()> {
    let bad_path = || invalid(format!("안전하지 않은 압축 항목 경로: {name}"));
    if name.starts_with(['/', '\\']) {
        return Err(bad_path());
    }
    let mut path = root.to_path_buf();
    for part in name
        .split(['/', '\\'])
        .filter(|part| !matches!(*part, "" | "."))
    {
        if !safe_name(part)
            || !matches!(
                Path::new(part).components().next(),
                Some(Component::Normal(_))
            )
        {
            return Err(bad_path());
        }
        path.push(part);
    }
    if directory {
        return fs::create_dir_all(path);
    }
    if path == root {
        return Err(bad_path());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut file = File::create_new(path)?;
    io::copy(data, &mut file)?;
    Ok(())
}

fn extract_zip(source: &Path, output: &Path) -> io::Result<()> {
    let mut archive = ZipArchive::new(File::open(source)?)?;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        let name = entry.name()?.into_owned();
        if entry.is_symlink() {
            return Err(invalid(format!("심볼릭 링크가 포함된 압축 항목: {name}")));
        }
        write_entry(output, &name, entry.is_dir(), &mut entry)?;
    }
    Ok(())
}

fn extract_7z(source: &Path, output: &Path) -> io::Result<()> {
    let mut archive = ArchiveReader::open(source, Password::empty()).map_err(io::Error::other)?;
    archive
        .for_each_entries(|entry, data| {
            // 7z carries Windows reparse points and Unix modes in the attributes field.
            let attrs = entry.windows_attributes();
            if entry.is_anti_item() || attrs & 0x400 != 0 || (attrs >> 16) & 0o170000 == 0o120000 {
                return Err(invalid(format!("지원하지 않는 압축 항목: {}", entry.name())).into());
            }
            write_entry(output, entry.name(), entry.is_directory(), data)?;
            Ok(true)
        })
        .map_err(io::Error::other)
}
