// A sample entry can carry more than one product for the same place.
// They are saved together in item_name, separated by ITEM_SEP, so one
// entry still gets one sample letter and one courier.

export const ITEM_SEP = " | ";

export const splitItems = (itemName) =>
    String(itemName || "")
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean);

export const joinItems = (names) =>
    names.map((n) => String(n || "").trim()).filter(Boolean).join(ITEM_SEP);

// "A", "A and B", "A, B and C" (for the sample letter)
export const itemsSentence = (itemName) => {
    const list = splitItems(itemName);
    if (list.length <= 1) return list[0] || "";
    return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
};
