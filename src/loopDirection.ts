// Catch simple divergent numeric loops before an awaited action can starve the
// VM timeout. Leave complex conditions and dynamic strides to the normal runner.
export function loopDirectionError(code: string): string | null {
  const pattern = /^\s*for\s*\(\s*(?:let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(-?\d+)\s*;\s*\1\s*([<>]=?)\s*(-?\d+)\s*;\s*(?:\1\s*(\+\+|--)|(\+\+|--)\s*\1)\s*\)/gm;
  for (const m of code.matchAll(pattern)) {
    const [,variable,from,test,to,post,pre] = m;
    const ascending = test.startsWith("<");
    const distance = (Number(to)-Number(from))*(ascending ? 1 : -1);
    if (distance < 0 || (distance === 0 && test.length === 1)) continue;
    if (ascending === ((post ?? pre)==="++")) continue;
    const body = code.slice(m.index! + m[0].length);
    if (/\b(?:break|return|throw)\b/.test(body)) continue;
    return "Error: loop counter "+variable+" moves away from its stopping bound. Check the comparison and increment before retrying.";
  }
  return null;
}
