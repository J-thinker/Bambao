// The text of a file picked for the knowledge base. PDF goes through pdf.js (already used by the file viewer); a docx
// is a zip with one XML part that holds the text, which needs no library.

/** Uncompressed size of the text part beyond which a docx is refused rather than inflated. */
const MAX_XML_BYTES = 50 * 1024 * 1024;

export async function documentText(file: File): Promise<string> {
	if (/\.pdf$/i.test(file.name)) return pdfText(await file.arrayBuffer());
	if (/\.docx$/i.test(file.name)) return docxText(await file.arrayBuffer());
	return file.text();
}

async function pdfText(data: ArrayBuffer): Promise<string> {
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/legacy/build/pdf.worker.mjs?url")).default;
	const task = pdfjs.getDocument({ data });
	try {
		const doc = await task.promise;
		const pages: string[] = [];
		for (let i = 1; i <= doc.numPages; i++) {
			const { items } = await (await doc.getPage(i)).getTextContent();
			pages.push(items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join(""));
		}
		return pages.join("\n\n").trim();
	} finally {
		await task.destroy();
	}
}

export async function docxText(data: ArrayBuffer): Promise<string> {
	const xml = await zipEntry(data, "word/document.xml");
	if (xml === undefined) throw new Error("not a docx file");
	return wordXmlText(xml);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s: string): string =>
	s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
		if (name[0] !== "#") return ENTITIES[name] ?? whole;
		return String.fromCodePoint(name[1] === "x" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1)));
	});

/** One line per paragraph. Automatic list numbers are not in the text runs and are not reproduced. */
function wordXmlText(xml: string): string {
	return xml
		.split("</w:p>")
		.map((paragraph) =>
			Array.from(paragraph.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(tab|br)\/>/g), (m) => (m[2] ? (m[2] === "tab" ? "\t" : "\n") : unescapeXml(m[1] ?? ""))).join(""),
		)
		.join("\n")
		.trim();
}

/** One file of a zip archive as UTF-8 text, found through the central directory; undefined when absent. */
async function zipEntry(data: ArrayBuffer, name: string): Promise<string | undefined> {
	const view = new DataView(data);
	// The end record is last, followed only by a comment of at most 64 KB.
	let end = data.byteLength - 22;
	while (end >= 0 && data.byteLength - end <= 22 + 0xffff && view.getUint32(end, true) !== 0x06054b50) end--;
	if (end < 0 || view.getUint32(end, true) !== 0x06054b50) return undefined;
	const count = view.getUint16(end + 10, true);
	let at = view.getUint32(end + 16, true);
	for (let i = 0; i < count && view.getUint32(at, true) === 0x02014b50; i++) {
		const nameLength = view.getUint16(at + 28, true);
		if (new TextDecoder().decode(new Uint8Array(data, at + 46, nameLength)) === name) {
			if (view.getUint32(at + 24, true) > MAX_XML_BYTES) return undefined;
			const method = view.getUint16(at + 10, true);
			const local = view.getUint32(at + 42, true);
			const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
			const packed = data.slice(start, start + view.getUint32(at + 20, true));
			if (method === 0) return new TextDecoder().decode(packed);
			if (method !== 8) return undefined;
			return new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
		}
		at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
	}
	return undefined;
}
