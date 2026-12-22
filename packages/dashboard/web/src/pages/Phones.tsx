/** The iPhone app: showing a pairing code, the paired phones, and turning access off. */
import { useEffect, useState } from "react";
import { call, type Output } from "../api.ts";
import { Alert, clock, problemOf, useCountdown, type Problem } from "../auth/fields.tsx";
import { Ago, Button, Waiting } from "../parts.tsx";
import { toast, useQuery } from "../state.ts";
import "../styles/phones.css";

export function Phones() {
  const access = useQuery("phoneAccess", {});
  const [pairing, setPairing] = useState<(Output<"startPairing"> & { known: string[] }) | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const left = useCountdown(pairing ? Date.parse(pairing.expiresAt) : undefined);
  const data = access.data;
  const reload = access.reload;

  const act = (work: () => Promise<unknown>) => async () => {
    setProblem(null);
    try { await work(); await reload(); } catch (error) { setProblem(problemOf(error)); }
  };
  const pair = act(async () => {
    const known = (data?.devices ?? []).map(({ id }) => id);
    setPairing({ ...await call("startPairing"), known });
  });
  const expired = pairing !== null && Date.now() >= Date.parse(pairing.expiresAt);
  const waiting = pairing !== null && !expired;

  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void reload(), 3000);
    return () => clearInterval(timer);
  }, [waiting, reload]);

  useEffect(() => {
    const paired = pairing && data?.devices.find(({ id }) => !pairing.known.includes(id));
    if (!paired) return;
    setPairing(null);
    toast(`${paired.name} is paired.`, false);
  }, [pairing, data]);

  const copy = () => navigator.clipboard.writeText(pairing?.link ?? "").then(() => toast("Copied.", false), () => toast("Couldn't copy the link.", true));

  return (
    <section className="acct">
      <h2>Your phone</h2>
      <p>See live stats and approve work from the SPECIALISE iPhone app, on the same network as this computer.</p>
      <Waiting loading={access.loading && !data} error={access.error} reload={reload} what="your phones" />
      {waiting && (
        <div className="phone-pair">
          <img className="acct-qr" alt="QR code to scan with the SPECIALISE iPhone app" src={"data:image/svg+xml;utf8," + encodeURIComponent(pairing.qr)} />
          <p>Scan this with your iPhone's Camera. It opens SPECIALISE and pairs this computer, after you confirm. No camera? Copy the link and paste it in the app.</p>
          <p>Works for <span className="tabular">{clock(left)}</span> more.</p>
          <div className="acct-row"><Button onClick={copy}>Copy link</Button><Button kind="quiet" onClick={() => setPairing(null)}>Done</Button></div>
        </div>
      )}
      {expired && <p>That QR code has ended.</p>}
      {data && data.devices.length > 0 && (
        <ul className="acct-list" aria-label="Paired phones">
          {data.devices.map((one) => (
            <li key={one.id}>
              <span>{one.name}<br /><small>Last seen <Ago time={one.lastSeenAt} /></small></span>
              <Button kind="quiet" aria-label={`Forget ${one.name}`} onClick={act(() => call("forgetPhone", { id: one.id }))}>Forget</Button>
            </li>
          ))}
        </ul>
      )}
      <Alert problem={problem} />
      {data && (
        <div className="acct-row">
          {!waiting && <Button kind="solid" onClick={pair}>{expired ? "Show a new QR code" : "Pair a phone"}</Button>}
          {data.on && <Button onClick={act(async () => { await call("stopPhoneAccess"); setPairing(null); })}>Turn off phone access</Button>}
        </div>
      )}
    </section>
  );
}
