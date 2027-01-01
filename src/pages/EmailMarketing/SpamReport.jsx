import React, { useMemo } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";

const SPAM_WORDS = [
  "100% free", "act now", "buy now", "cash bonus", "click here", "congratulations", "double your", "earn money",
  "free gift", "guaranteed", "limited time", "lowest price", "make money", "no cost", "no risk", "risk free",
  "urgent", "winner", "you have been selected",
];

// Each check: [passed, text when it passes, advice when it does not]
export const spamChecks = (subject, body) => {
  const doc = new DOMParser().parseFromString(body, "text/html");
  const text = (doc.body.textContent || "").replace(/\s+/g, " ").trim();
  const all = `${subject} ${text}`;
  const letters = subject.replace(/\{\{.*?\}\}/g, "").replace(/[^A-Za-z]/g, "");
  const words = SPAM_WORDS.filter((w) => all.toLowerCase().includes(w));
  const images = [...doc.images];
  const links = [...doc.querySelectorAll("a[href]")].map((a) => a.getAttribute("href"));
  const size = new Blob([body]).size;

  return [
    [subject.trim().length > 0 && subject.length <= 70, "Subject length is good", "Keep the subject between 1 and 70 characters"],
    [letters.length < 6 || letters !== letters.toUpperCase(), "Subject is not in capitals", "Do not write the whole subject in capitals"],
    [!/!{2,}|\?{2,}/.test(all) && !/!/.test(subject), "Punctuation is normal", "Remove exclamation marks from the subject and repeated ones from the text"],
    [words.length === 0, "No typical spam words", `Typical spam words: ${words.join(", ")}`],
    [text.length >= 80, "Enough text", "Write a little more text; very short emails look suspicious"],
    [images.length === 0 || text.length >= images.length * 100, "Good balance of text and images", "Add more text for the number of images"],
    [images.every((i) => i.getAttribute("alt")), "Images have a description", "Give every image a description, for people whose mail app hides images"],
    [!links.some((l) => /\/\/(bit\.ly|tinyurl\.com|goo\.gl|t\.co|cutt\.ly|is\.gd)\//i.test(l)), "No shortened links", "Use full links instead of shortened ones such as bit.ly"],
    [links.length <= 10, "Number of links is fine", `${links.length} links are too many; keep it under 10`],
    [/\{\{.*?\}\}/.test(`${subject} ${body}`), "Personal: uses contact details", "Add a contact detail such as {{name}}, so emails are not all identical"],
    [size < 100000, "Size is fine", "The email is over 100 KB; Gmail will cut it off"],
  ];
};

export default function SpamReport({ subject, body }) {
  const checks = useMemo(() => spamChecks(subject, body), [subject, body]);
  const failed = checks.filter(([ok]) => !ok);

  return (
    <details className="em-spam" open={failed.length > 0}>
      <summary>
        Spam check: {failed.length === 0 ? "no problems found" : `${failed.length} ${failed.length === 1 ? "thing" : "things"} to improve`}
      </summary>
      <ul>
        {[...failed, ...checks.filter(([ok]) => ok)].map(([ok, good, bad]) => (
          <li key={good}>
            {ok ? <CheckCircle2 size={16} className="em-ok-icon" aria-label="Good" /> : <AlertTriangle size={16} className="em-warn-icon" aria-label="Improve" />}
            {ok ? good : bad}
          </li>
        ))}
      </ul>
    </details>
  );
}
