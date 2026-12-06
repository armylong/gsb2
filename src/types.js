export function selStart(s) {
    return Math.min(s.anchor, s.focus);
}
export function selEnd(s) {
    return Math.max(s.anchor, s.focus);
}
export function selIsRange(s) {
    return !!s && selStart(s) !== selEnd(s);
}
