import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "react-toastify";
import Banner from "../../components/Banner/Banner.jsx";
import { whatsappCenter, syncApiMessages } from "../../api/waCenterApi";
import { waDesk } from "../../api/waDeskApi";
import { buildRows, useNow } from "./deskUtils";
import DeskInbox from "./DeskInbox.jsx";
import LeadsBoard from "./LeadsBoard.jsx";
import ProtectionTab from "./ProtectionTab.jsx";
import NumberSwitcher, { useWaNumbers } from "../../components/WhatsApp/NumberSwitcher.jsx";
import "./WhatsAppDesk.css";

/*
 * WhatsApp Sales Desk: one shared inbox for the business WhatsApp number.
 *   Inbox       – who owns each chat, reply timers (Late / Due in), notes,
 *                 quick replies, mark done
 *   Leads       – every chat as a card on a board by stage
 *   Protection  – official numbers and fake numbers customers reported on
 *                 the public /verify page
 *
 * Messages come from WhatsApp Center (wa_center.php); the desk's own data
 * from wa_desk.php.
 *
 * The desk shows one business number at a time: Admin chooses it at the
 * top, everyone else always works on the number Admin assigned to them.
 */

const CHATS_REFRESH_MS = 5000;
const DESK_REFRESH_MS = 15000;

const TABS = [
    { key: "inbox", label: "Inbox" },
    { key: "leads", label: "Leads" },
    { key: "protection", label: "Protection" },
];

const EMPTY_DESK = { me: null, chats: {}, staff: [], quick_replies: [], note_counts: {}, settings: { reply_minutes: 15 } };

// Runs `fn` now, then every `ms` while the browser tab is visible, and at
// once when the user comes back to the tab.
const usePolling = (fn, ms) => {
    useEffect(() => {
        fn();
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") fn();
        }, ms);
        const onVisible = () => {
            if (document.visibilityState === "visible") fn();
        };
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            clearInterval(timer);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [fn, ms]);
};

export default function WhatsAppDesk() {
    const [searchParams, setSearchParams] = useSearchParams();
    const tab = TABS.some((t) => t.key === searchParams.get("tab")) ? searchParams.get("tab") : "inbox";
    const activeNumber = searchParams.get("chat") || "";

    const [chats, setChats] = useState([]);
    const [chatsLoaded, setChatsLoaded] = useState(false);
    const [desk, setDesk] = useState(EMPTY_DESK);
    const [canSend, setCanSend] = useState(false);
    const now = useNow(1000);
    const numbersState = useWaNumbers({ allowAll: false });
    const { ready: numbersReady, active: activeLine } = numbersState;

    const go = useCallback((nextTab, number) => {
        const params = {};
        if (nextTab !== "inbox") params.tab = nextTab;
        if (number) params.chat = number;
        setSearchParams(params);
    }, [setSearchParams]);

    const loadChats = useCallback(async () => {
        // Wait until the number is known, so a chat list of another number never shows.
        if (!numbersReady) return;
        try {
            const result = await whatsappCenter("inbox");
            setChats(result.data || []);
        } catch (error) {
            console.error(error);
        } finally {
            setChatsLoaded(true);
        }
    }, [numbersReady, activeLine]);

    const loadDesk = useCallback(async () => {
        try {
            const result = await waDesk("load");
            setDesk({
                me: result.me,
                chats: Object.fromEntries((result.chats || []).map((c) => [c.number, c])),
                staff: result.staff || [],
                quick_replies: result.quick_replies || [],
                note_counts: result.note_counts || {},
                settings: result.settings || EMPTY_DESK.settings,
            });
        } catch (error) {
            console.error(error);
            toast.error(`Sales Desk: ${error.message}`, { toastId: "wa-desk-load" });
        }
    }, []);

    usePolling(loadChats, CHATS_REFRESH_MS);
    usePolling(loadDesk, DESK_REFRESH_MS);

    // Another number chosen: start from an empty list (no chats of the old number).
    useEffect(() => {
        setChats([]);
        setChatsLoaded(false);
    }, [activeLine]);

    useEffect(() => {
        if (!numbersReady) return;
        whatsappCenter("summary")
            .then((result) => setCanSend(!!result.can_send))
            .catch((error) => toast.error(error.message));
        // Quotation Wise API sends show up as chats too.
        syncApiMessages().then(loadChats);
    }, [loadChats, numbersReady]);

    // Changes the screen at once, saves, then reloads the desk data so
    // everyone's changes show. On error the reload undoes the local change.
    const deskAction = useCallback(async (action, body, localPatch) => {
        if (localPatch && body.number) {
            setDesk((prev) => ({
                ...prev,
                chats: { ...prev.chats, [body.number]: { ...(prev.chats[body.number] || {}), ...localPatch } },
            }));
        }
        try {
            const result = await waDesk(action, body);
            return result;
        } catch (error) {
            toast.error(error.message);
            throw error;
        } finally {
            loadDesk();
        }
    }, [loadDesk]);

    const rows = useMemo(() => buildRows({
        chats,
        deskChats: desk.chats,
        noteCounts: desk.note_counts,
        me: desk.me,
        replyMinutes: desk.settings.reply_minutes,
        now,
    }), [chats, desk, now]);

    const waitingCount = rows.filter((r) => r.waiting).length;
    const lateCount = rows.filter((r) => r.late).length;

    return (
        <>
            <Banner />
            <div className="wd-page">
                <header className="wd-head">
                    <div>
                        <h2>WhatsApp Sales Desk</h2>
                        <p>Every WhatsApp enquiry in one shared inbox: who is answering, who is waiting, and where each lead stands.</p>
                        <div style={{ marginTop: "8px" }}>
                            <NumberSwitcher state={numbersState} allowAll={false} compact />
                        </div>
                    </div>
                    <nav className="wd-tabs" aria-label="Sales Desk sections">
                        {TABS.map((t) => (
                            <button
                                key={t.key}
                                type="button"
                                className={tab === t.key ? "is-active" : ""}
                                onClick={() => go(t.key, t.key === "inbox" ? activeNumber : "")}
                            >
                                {t.label}
                                {t.key === "inbox" && waitingCount > 0 && (
                                    <span className={`wd-tab-count ${lateCount ? "is-late" : ""}`}>{waitingCount}</span>
                                )}
                            </button>
                        ))}
                    </nav>
                </header>

                {tab === "inbox" && (
                    <DeskInbox
                        key={activeLine}
                        rows={rows}
                        loaded={chatsLoaded}
                        desk={desk}
                        canSend={canSend}
                        activeNumber={activeNumber}
                        onOpen={(number) => go("inbox", number)}
                        deskAction={deskAction}
                        reloadChats={loadChats}
                        reloadDesk={loadDesk}
                    />
                )}
                {tab === "leads" && (
                    <LeadsBoard
                        rows={rows}
                        desk={desk}
                        onOpen={(number) => go("inbox", number)}
                        deskAction={deskAction}
                    />
                )}
                {tab === "protection" && <ProtectionTab />}
            </div>
        </>
    );
}
