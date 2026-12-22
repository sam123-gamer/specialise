import { MachineStrip } from "./features/MachineStrip.tsx";
import { NoticeCentre } from "./features/Notices.tsx";
import { Icon } from "./icons.tsx";
import { Link } from "./parts.tsx";
import { useApp } from "./state.ts";

/** The slim bar over the work area: where you are, and the questions waiting. */
export function TopBar({ title, folder }: { title: string; folder: string | undefined }) {
  const { approvals } = useApp();
  return (
    <div className="bar">
      <nav aria-label="Where you are">
        <ol className="crumbs">
          {folder !== undefined && <li>{folder}</li>}
          <li aria-current="page">{title}</li>
        </ol>
      </nav>
      <MachineStrip />
      <NoticeCentre place="bar" />
      <Link to="/needs-you" className="round bell" title="Needs you">
        <Icon name="bell" /><span className="unseen">Needs you, {approvals.length} waiting</span>
        {approvals.length > 0 && <b className="count" aria-hidden="true">{approvals.length}</b>}
      </Link>
    </div>
  );
}
