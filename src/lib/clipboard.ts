// Clipboard access may be missing or denied in an embedded or insecure context.
export async function copyText(text: () => string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text());
    return true;
  } catch {
    return false;
  }
}
