// "Send to Scholars": propose this byline iD for this person to Scholars, which decides it. RPM never
// confirms an iD itself. The route answers 404 while ORCID_PROPOSAL is off and "unavailable" when
// its tables are missing; both render nothing. Scholars' decisions arrive with its nightly export,
// so a state here can be a day behind. Plan: Roadmap/rpm-orcid-to-scholars-not-in-scholars-plan.md.
import { useCallback, useEffect, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { reciterConfig } from "../../../../config/local";
import { recordedFetch } from "../../../utils/authorshipsCalls";

type State =
  | { state: "none" }
  | { state: "sent"; proposedAt: string | null; proposedBy: string }
  | { state: "sent_other"; otherCwid: string; otherName: string | null }
  | { state: "confirmed"; decidedAt: string | null }
  | { state: "dismissed"; name: string | null }
  | { state: "other_id"; onFile: string }
  | { state: "held_other"; otherCwid: string };
// `withdrawable`: this person's own proposal is still undecided in Scholars, whatever else it has on file.
type Loaded = State & { withdrawable?: boolean };

const URL = "/api/db/authorships/orcid-proposal";
const MUTED: CSSProperties = { color: "var(--pm-muted-foreground)" };
const LINK: CSSProperties = { border: 0, background: "none", padding: 0, font: "inherit", fontSize: 12, fontWeight: 600, color: "var(--pm-slate)", cursor: "pointer" };
const day = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};
const headers = { Accept: "application/json", "Content-Type": "application/json", Authorization: reciterConfig.backendApiKey };

/** The text and action for one state. Null renders nothing. */
// `labelled`: render as the two cells of a "Scholars" row in the ORCID panel's grid.
export const OrcidProposalLine = ({ cwid, orcid, pmid, compact = false, labelled = false }: {
  cwid: string; orcid: string; pmid?: number | null; compact?: boolean; labelled?: boolean;
}) => {
  const [st, setSt] = useState<Loaded | null>(null); // null = hidden (loading, flag off, no access, tables missing)
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    setSt(null); setErr(null);
    recordedFetch(`${URL}?cwid=${encodeURIComponent(cwid)}&orcid=${encodeURIComponent(orcid)}`,
      { credentials: "same-origin", signal: ctl.signal, headers }, { site: "orcidProposal" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!ctl.signal.aborted) setSt(d && d.state && d.state !== "unavailable" ? d : null); })
      .catch(() => { if (!ctl.signal.aborted) setSt(null); });
    return () => ctl.abort();
  }, [cwid, orcid]);

  const send = useCallback(async (method: "POST" | "DELETE") => {
    setBusy(true); setErr(null);
    try {
      const r = await recordedFetch(URL, {
        credentials: "same-origin", method, headers, body: JSON.stringify({ cwid, orcid, ...(method === "POST" ? { pmid: pmid ?? null } : {}) }),
      }, { site: "orcidProposal" });
      const d = await r.json().catch(() => null);
      if (d?.state && d.state !== "unavailable") setSt(d);
      if (!r.ok) setErr(d?.message || `Could not ${method === "POST" ? "send" : "withdraw"} (HTTP ${r.status})`);
    } catch {
      setErr("Could not reach the server");
    } finally {
      setBusy(false);
    }
  }, [cwid, orcid, pmid]);

  if (!st) return null;
  let body: ReactNode;
  switch (st.state) {
    case "none":
      body = (
        <button type="button" disabled={busy} onClick={() => send("POST")} style={LINK}
          title={`Ask Scholars to review ${orcid} as ${cwid}'s ORCID iD. Scholars decides; nothing changes here until it does.`}>
          {busy ? "Sending…" : "Send to Scholars"}
        </button>
      );
      break;
    case "sent":
      body = (
        <>
          <span>Sent to Scholars {day(st.proposedAt)} by {st.proposedBy}</span>
          {" · "}
          <button type="button" disabled={busy} onClick={() => send("DELETE")} style={LINK}>{busy ? "Withdrawing…" : "Withdraw"}</button>
        </>
      );
      break;
    case "sent_other":
      body = <span style={MUTED}>This iD was sent for {st.otherName ? `${st.otherName} (${st.otherCwid})` : st.otherCwid}</span>;
      break;
    case "confirmed":
      body = <span style={{ fontWeight: 600, color: "var(--pm-slate)" }}>Confirmed in Scholars{st.decidedAt ? ` ${day(st.decidedAt)}` : ""}</span>;
      break;
    case "dismissed":
      body = <span style={MUTED}>Scholars says this iD is not {st.name || cwid}</span>;
      break;
    case "other_id":
      body = <span style={MUTED}>Scholars has {st.onFile} on file</span>;
      break;
    case "held_other":
      body = <span style={MUTED}>Scholars has this iD on file for {st.otherCwid}</span>;
      break;
  }
  // A proposal Scholars hasn't decided can always be taken back, so it doesn't keep holding the iD.
  if ((st.state === "other_id" || st.state === "held_other") && st.withdrawable) {
    body = (
      <>
        {body}
        {" · "}
        <button type="button" disabled={busy} onClick={() => send("DELETE")} style={LINK}
          title="Withdraw the proposal this page sent earlier">{busy ? "Withdrawing…" : "Withdraw"}</button>
      </>
    );
  }
  const line = (
    <span data-orcid-proposal={st.state} style={{ fontSize: compact ? 12 : 12.5, minWidth: 0, overflowWrap: "anywhere" }}>
      {body}
      {err && <span role="alert" style={{ color: "var(--pm-red)" }}> · {err}</span>}
    </span>
  );
  if (!labelled) return line;
  return (
    <>
      <span style={{ ...MUTED, cursor: "help" }} title={`Whether ${cwid}'s ORCID iD is in Scholars. Scholars decides; its decisions reach this page overnight.`}>Scholars</span>
      {line}
    </>
  );
};

export default OrcidProposalLine;
