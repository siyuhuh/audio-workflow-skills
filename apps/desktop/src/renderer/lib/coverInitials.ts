/**
 * The letters a cover without a picture shows. Video titles open with tags such as 【4K修復】 or
 * [MV], so the first characters are often a bracket and a digit. A name in 《 》 is the song's; else
 * bracketed tags are dropped, and what is left gives its first [count] letters or digits.
 */
export function coverInitials(title: string, count = 2): string {
  const named = title.match(/《([^》]+)》/)?.[1];
  const plain = named ?? title.replace(/【[^】]*】|\[[^\]]*\]|（[^）]*）|\([^)]*\)/g, " ");
  const letters = Array.from(plain).filter((char) => /[\p{L}\p{N}]/u.test(char));
  const fallback = Array.from(title).filter((char) => /[\p{L}\p{N}]/u.test(char));
  return (letters.length ? letters : fallback).slice(0, count).join("").toUpperCase();
}
