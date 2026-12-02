const fileTypeByExtension = new Map([
  ['.java', 'source'], ['.kt', 'source'], ['.rs', 'source'], ['.py', 'source'],
  ['.js', 'source'], ['.ts', 'source'], ['.jsx', 'source'], ['.tsx', 'source'],
  ['.xml', 'config'], ['.sql', 'config'], ['.json', 'config'], ['.yaml', 'config'],
  ['.yml', 'config'], ['.toml', 'config'], ['.properties', 'config'],
  ['.log', 'text'], ['.txt', 'text'], ['.md', 'text'],
  ['.bat', 'script'], ['.cmd', 'script'], ['.sh', 'script'], ['.ps1', 'script'],
  ['.jar', 'archive'], ['.war', 'archive'], ['.ear', 'archive'], ['.zip', 'archive'],
  ['.7z', 'archive'], ['.tar', 'archive'], ['.gz', 'archive'], ['.tar.gz', 'archive'],
  ['.tgz', 'archive'], ['.tar.bz2', 'archive'], ['.tar.xz', 'archive'], ['.tar.zst', 'archive'],
]);

export function coloredFileSuffix(name: string) {
  const suffix = /\.(?:tar\.(?:gz|bz2|xz|zst)|[^.]+)$/i.exec(name);
  if (!suffix?.index) return;
  const type = fileTypeByExtension.get(suffix[0].toLowerCase());
  if (type) return { index: suffix.index, type };
}
