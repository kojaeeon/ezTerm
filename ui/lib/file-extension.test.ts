import { describe, expect, it } from 'vitest';
import { coloredFileSuffix } from './file-extension';

describe('file extension colors', () => {
  it.each([
    ['CustomerService.java', '.java', 'source'],
    ['customer.mapper.XML', '.XML', 'config'],
    ['test.sql', '.sql', 'config'],
    ['server.log', '.log', 'text'],
    ['deploy.bat', '.bat', 'script'],
    ['cdd-app.JAR', '.JAR', 'archive'],
    ['backup.TAR.GZ', '.TAR.GZ', 'archive'],
  ])('colors just the suffix of %s', (name, extension, type) => {
    const suffix = coloredFileSuffix(name);
    expect(suffix?.type).toBe(type);
    expect(name.slice(suffix?.index)).toBe(extension);
  });

  it.each(['README', '.log', 'scratch.', 'file.unknown', 'test.java.bak'])(
    'keeps %s in the default color',
    (name) => expect(coloredFileSuffix(name)).toBeUndefined(),
  );
});
