const CAN_HOLD = "a[href], button:not(:disabled), [tabindex]:not(dialog)";

/**
 * Keeps the keyboard's place when a control disappears because of what it did.
 * Goes to what's nearest, never straight onto another question's answer.
 */
export function keepPlace(from: Element | null): void {
  const main = document.querySelector("main");
  const inQuestion = from?.closest(".approval") !== null && from !== null;
  const above: Element[] = [];
  for (let at = from?.parentElement; at && at !== main; at = at.parentElement) above.push(at);
  let tries = 10; // What changed on screen can arrive a little after the answer does.
  const look = () => {
    if (document.activeElement === document.body) {
      const near = above.find((one) => one.isConnected && (one.matches(CAN_HOLD) || one.querySelector(CAN_HOLD)));
      const next = inQuestion ? document.querySelector<HTMLElement>(".approval") : near?.matches(CAN_HOLD) ? near as HTMLElement : near?.querySelector<HTMLElement>(CAN_HOLD);
      (next ?? main)?.focus({ preventScroll: next === undefined || next === null });
      return;
    }
    if ((tries -= 1) > 0) setTimeout(look, 60);
  };
  setTimeout(look);
}
