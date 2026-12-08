/** Insert the suffix before the final extension, but keep dotfiles intact. */
export function duplicateName(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1
    ? name.slice(0, dot) + ' - 복사본' + name.slice(dot)
    : name + ' - 복사본';
}
