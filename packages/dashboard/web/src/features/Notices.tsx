import { useId, useState, useSyncExternalStore } from "react";
import { Icon } from "../icons.tsx";
import { Ago, Button, Link } from "../parts.tsx";
import { useApp } from "../state.ts";
import { clearNotices, markRead, notices, unread, watchNotices } from "./notices.ts";

/** A button with the unread count, and what's been said since you last looked. */
export function NoticeCentre({ place }: { place: "bar" | "rail" }) {
  const list = useSyncExternalStore(watchNotices, notices);
  const { approvals } = useApp();
  const id = useId();
  const [open, setOpen] = useState(false);
  const count = unread(list);
  const waiting = new Set(approvals.map((one) => `approval:${one.id}`));
  const shut = () => (document.getElementById(id) as HTMLElement & { hidePopover(): void } | null)?.hidePopover();
  return (
    <div className={`notice-place at-${place}`}>
      <button type="button" className="round" popoverTarget={id} title="Notifications" aria-label={`Notifications, ${count} unread`}>
        <Icon name="inbox" />{count > 0 && <b className="count" aria-hidden="true">{count > 9 ? "9+" : count}</b>}
      </button>
      <div id={id} popover="auto" className="menu notices" role="dialog" aria-labelledby={`${id}-title`}
        onToggle={(event) => {
          const now = event.newState === "open";
          setOpen(now);
          if (!now) markRead();
        }}>
        <header><h2 id={`${id}-title`}>Notifications</h2>{list.length > 0 && <Button kind="quiet" onClick={clearNotices}>Clear all</Button>}</header>
        {list.length === 0 ? <p className="quiet-text">Nothing yet. Approval requests and finished tasks collect here.</p> : (
          <ul>
            {open && list.map((one) => (
              <li key={one.id} data-tone={one.tone} data-unread={!one.read || undefined}>
                <i aria-hidden="true" />
                <div>
                  {one.to ? <Link to={one.to} onClickCapture={shut}>{one.text}</Link> : <span>{one.text}</span>}
                  <small>{!one.read && <span className="unseen">Unread. </span>}{waiting.has(one.id) && "Still waiting. "}<Ago time={one.at} /></small>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
