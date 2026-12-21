import { describe, expect, it } from 'vitest';
import { answerParts, cleanTerminalSelection, highlightTokens, questionPayload, runnableDiagnostic, sameOrigin } from './pico-chat';

const origin = {tabId:'a', connectionId:1, name:'Pi', shell:'ssh' as const, address:'u@pi:22'};
describe('PicoLink chat boundaries', () => {
  it('pins the attachment and does not send connection metadata', () => {
    const goal = questionPayload('왜 실패했어?', {origin, text:'실패\n<bad>'});
    expect(goal).toContain(JSON.stringify('실패\n<bad>'));
    expect(goal).not.toContain(origin.address);
    expect(questionPayload('질문', null)).toBe('질문');
    expect(sameOrigin(origin, {...origin, connectionId:2})).toBe(false);
    expect(sameOrigin(origin, {...origin, tabId:'b'})).toBe(false);
    expect(sameOrigin(origin, {...origin})).toBe(true);
    expect(cleanTerminalSelection('한글\r\n출력\u0000\u202e')).toBe('한글\n출력');
  });
  it('preserves code for copy and never executes an incomplete fence', () => {
    expect(answerParts('설명\n```bash\nss -ltn\n```')).toEqual([
      {kind:'text',text:'설명'}, {kind:'code',lang:'bash',text:'ss -ltn'},
    ]);
    expect(answerParts('~~~sql\nSELECT 1\n~~~~')[0]).toMatchObject({kind:'code',lang:'sql'});
    expect(answerParts('```bash\npwd')[0].kind).toBe('text');
    expect(highlightTokens('SELECT 1', 'sql').map(x=>x.text).join('')).toBe('SELECT 1');
  });
  it('enables exact single-line diagnostics only', () => {
    expect(runnableDiagnostic('bash', "ss -ltnp 'sport = :8080'", 'ssh')).toBeTruthy();
    for (const command of ['pwd\n', 'pwd\nwhoami', 'pwd; id', 'pwd | sh', 'pwd $(id)', 'sudo ss -ltn', "ss -ltnp 'sport = :65536'"]) {
      expect(runnableDiagnostic('bash', command, 'ssh')).toBeNull();
    }
    expect(runnableDiagnostic('sql','pwd', 'ssh')).toBeNull();
    expect(runnableDiagnostic('powershell','Get-Date', 'powershell')).toBe('Get-Date');
    expect(runnableDiagnostic('cmd','ver', 'cmd')).toBe('ver');
    expect(runnableDiagnostic('cmd','ver', 'powershell')).toBeNull();
    expect(runnableDiagnostic('powershell','Get-Date; hostname', 'powershell')).toBeNull();
  });
});
