/**
 * One message carried to the next screen.
 *
 * After Publish the editor is sent back to the list they work from, and the
 * story or short they finished leaves it. A list that simply lacks it says
 * nothing; this lets the list say "Published: <title>" once, on arrival.
 *
 * Read with `peekFlash` (pure, so a state initialiser React runs twice in
 * development reads it both times) and then cleared with `clearFlash` from an
 * effect, so going back to the list later does not show it again.
 */
let pending: string | null = null;

export function flash(message: string): void {
  pending = message;
}

export function peekFlash(): string | null {
  return pending;
}

export function clearFlash(): void {
  pending = null;
}
