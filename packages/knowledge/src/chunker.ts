export interface ChunkOptions {
	size?: number;
	overlap?: number;
}

/** "第三条", "第 2 章"... at the start of a line: how regulations and official documents number their parts. */
const CLAUSE = "[ \\t\\u3000]*第[一二三四五六七八九十百千零〇两\\d]+[编章节条]";
const OPENS_SECTION = new RegExp(`^\\s*(?:#|${CLAUSE})`);
const SENTENCE_END = /[。！？!?；;\n]|\.\s/;

/** Tried in order. A RegExp only marks a position, so the text on both sides stays as it was. */
const SEPARATORS: (string | RegExp)[] = ["\n#", new RegExp(`(?=\\n${CLAUSE})`), "\n\n", "\n", /(?<=[。！？；])/, /(?<=\. )/, " "];

/**
 * Split text into overlapping chunks, preferring heading, numbered clause, paragraph, line, sentence
 * and finally hard boundaries, in that order.
 */
export function chunkText(text: string, options: ChunkOptions = {}): string[] {
	const size = options.size ?? 800;
	const overlap = Math.min(options.overlap ?? 120, Math.floor(size / 2));
	const normalized = text.replace(/\r\n/g, "\n").trim();
	if (!normalized) return [];

	const pieces = split(normalized, size, SEPARATORS);
	const chunks: string[] = [];
	let current = "";
	for (const piece of pieces) {
		if (current && current.length + piece.length > size) {
			chunks.push(current.trim());
			// A new heading or clause stands on its own: the end of the one before it is not its beginning.
			current = OPENS_SECTION.test(piece) ? "" : carry(current, overlap);
		}
		current += piece;
	}
	if (current.trim()) chunks.push(current.trim());
	return chunks;
}

/** The end of a chunk that the next one repeats: whole sentences, or a plain tail when the text has no sentences. */
function carry(chunk: string, overlap: number): string {
	if (overlap <= 0) return "";
	const tail = chunk.slice(-overlap);
	const end = SENTENCE_END.exec(tail);
	if (end) return tail.slice(end.index + end[0].length);
	return SENTENCE_END.test(chunk) ? "" : tail;
}

function split(text: string, size: number, separators: (string | RegExp)[]): string[] {
	if (text.length <= size) return [text];
	const [sep, ...rest] = separators;
	if (sep === undefined) {
		const out: string[] = [];
		for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
		return out;
	}
	const parts = text.split(sep);
	if (parts.length === 1) return split(text, size, rest);
	return parts.flatMap((part, i) => split(i === 0 || typeof sep !== "string" ? part : sep + part, size, rest));
}
