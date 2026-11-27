// JSON-LD for a <script type="application/ld+json"> block. Text in it can come
// from the office (Drive descriptions), so "<" is escaped: a "</script>" in a
// description would otherwise close the block and run as HTML.
/** @param {unknown} data */
export const ldJson = (data) => JSON.stringify(data).replace(/</g, '\\u003c');
