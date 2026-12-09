export function greet(name: string): string {
  return `こんにちは、${name}さん`;
}

if (import.meta.main) {
  console.log(greet("{{NAME}}"));
}
