import React, { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import Banner from "../../components/Banner/Banner.jsx";
import { emailApi } from "./emailApi";
import Overview from "./Overview";
import SendEmail from "./SendEmail";
import Verify from "./Verify";
import Campaigns from "./Campaigns";
import Contacts from "./Contacts";
import Templates from "./Templates";
import Senders from "./Senders";
import "./EmailMarketing.css";

const TABS = [
  ["overview", "Overview"],
  ["send", "Send email"],
  ["campaigns", "Campaigns"],
  ["contacts", "Contacts"],
  ["verify", "Verify"],
  ["templates", "Templates"],
  ["senders", "Sender accounts"],
];

export default function EmailMarketing() {
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const tab = TABS.some(([key]) => key === params.get("tab")) ? params.get("tab") : "overview";
  const go = (key, extra = {}) => { setParams({ tab: key, ...extra }); reload(); };
  const start = params.get("open") ? { open: Number(params.get("open")) } : params.get("new") ? { edit: 0 } : null;

  const reload = useCallback(async () => {
    try {
      setData(await emailApi("init"));
      setError("");
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => { reload(); }, [reload]);

  return (
    <>
      <Banner />
      <div className="em-page" role="main">
        <header className="em-head">
          <h1>Email Marketing</h1>
          <nav aria-label="Email Marketing sections">
            {TABS.map(([key, label]) => (
              <button type="button" key={key} aria-current={tab === key ? "page" : undefined}
                onClick={() => go(key)}>{label}</button>
            ))}
          </nav>
        </header>
        {error && <p className="em-note em-warn">{error} <button type="button" className="em-link" onClick={reload}>Try again</button></p>}
        {!data && !error && <p className="em-empty">Loading...</p>}
        {data && tab === "overview" && <Overview go={go} />}
        {data && tab === "send" && <SendEmail data={data} openSenders={() => go("senders")} onSent={(id) => go("campaigns", { open: id })} />}
        {data && tab === "campaigns" && <Campaigns key={params.toString()} data={data} start={start} />}
        {data && tab === "verify" && <Verify lists={data.lists} reload={reload} />}
        {data && tab === "contacts" && <Contacts lists={data.lists} reload={reload} />}
        {data && tab === "templates" && <Templates templates={data.templates} reload={reload} />}
        {data && tab === "senders" && <Senders data={data} reload={reload} />}
      </div>
    </>
  );
}
