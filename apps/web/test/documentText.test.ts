import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { docxText } from "../src/lib/document-text.ts";

/** A zip with one deflated entry: local header, data, central directory, end record. */
function zip(name: string, content: string): ArrayBuffer {
	const file = Buffer.from(name);
	const data = deflateRawSync(Buffer.from(content));
	const local = Buffer.alloc(30);
	local.writeUInt32LE(0x04034b50, 0);
	local.writeUInt16LE(8, 8);
	local.writeUInt16LE(file.length, 26);
	const central = Buffer.alloc(46);
	central.writeUInt32LE(0x02014b50, 0);
	central.writeUInt16LE(8, 10);
	central.writeUInt32LE(data.length, 20);
	central.writeUInt32LE(Buffer.byteLength(content), 24);
	central.writeUInt16LE(file.length, 28);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(1, 10);
	end.writeUInt32LE(30 + file.length + data.length, 16);
	return new Uint8Array(Buffer.concat([local, file, data, central, file, end])).buffer;
}

describe("docxText", () => {
	it("reads one line per paragraph from a docx", async () => {
		const xml = '<w:document><w:body><w:p><w:pPr><w:tabs><w:tab w:val="left"/></w:tabs></w:pPr><w:r><w:t>第一条</w:t><w:tab/><w:t xml:space="preserve">A &amp; B</w:t></w:r></w:p><w:tbl><w:p><w:r><w:t>&#x4E8C;</w:t></w:r></w:p></w:tbl></w:body></w:document>';
		expect(await docxText(zip("word/document.xml", xml))).toBe("第一条\tA & B\n二");
	});

	it("rejects a zip that is not a docx", async () => {
		await expect(docxText(zip("other.txt", "x"))).rejects.toThrow();
	});
});
