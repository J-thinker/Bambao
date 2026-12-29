import { Type } from "typebox";
import type { PluginContext } from "@bambao/plugin-sdk";
import type { KnowledgeService } from "./service.ts";

/** How many titles one `knowledge_list` call returns. */
const LIST_PAGE = 200;

/** Exposes knowledge bases to the agent as `knowledge_search` and `knowledge_list`, and lists the populated ones in the system prompt. */
export function registerKnowledge(ctx: PluginContext, service: KnowledgeService): void {
	ctx.tools.register({
		name: "knowledge_search",
		label: "知识库检索",
		description:
			"Search the user's knowledge bases for relevant passages. Use when the question may be answered by the user's own documents. Returns passages with source titles.",
		promptSnippet: "knowledge_search: semantic search over the user's knowledge bases",
		parameters: Type.Object({
			query: Type.String({ description: "Natural language search query" }),
			knowledgeBaseId: Type.Optional(Type.String({ description: "Restrict to one knowledge base id; omit to search all" })),
			topK: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "Number of passages (default 5)" })),
		}),
		async execute(_toolCallId, params) {
			const bases = service.list().filter((b) => b.chunkCount > 0 && (!params.knowledgeBaseId || b.id === params.knowledgeBaseId));
			if (!bases.length) {
				return { content: [{ type: "text", text: "No populated knowledge base is available." }], details: { hits: [] } };
			}
			const topK = params.topK ?? 5;
			const results = await Promise.all(
				bases.map(async (b) => (await service.search(b.id, params.query, topK)).map((h) => ({ ...h, base: b.name }))),
			);
			const hits = results.flat().sort((a, b) => b.score - a.score).slice(0, topK);
			const text = hits.length
				? hits.map((h, i) => `[${i + 1}] ${h.base} / ${h.title} (score ${h.score.toFixed(3)})\n${h.text}`).join("\n\n---\n\n")
				: "No relevant passages found.";
			return { content: [{ type: "text", text }], details: { hits } };
		},
	});

	ctx.tools.register({
		name: "knowledge_list",
		label: "知识库文档列表",
		description:
			"List the documents in the user's knowledge bases (titles, chunk counts, dates). Use to answer whether something is in there or which files cover a topic; use knowledge_search for what they say.",
		promptSnippet: "knowledge_list: list the documents in the user's knowledge bases",
		parameters: Type.Object({
			knowledgeBaseId: Type.Optional(Type.String({ description: "Restrict to one knowledge base id; omit to list all" })),
			match: Type.Optional(Type.String({ description: "Only titles containing this text" })),
			offset: Type.Optional(Type.Integer({ minimum: 0, description: "Skip this many documents, for the next page" })),
		}),
		async execute(_toolCallId, params) {
			const match = params.match?.trim().toLowerCase() ?? "";
			const all = service
				.list()
				.filter((b) => !params.knowledgeBaseId || b.id === params.knowledgeBaseId)
				.flatMap((b) => service.documents(b.id).map((d) => ({ base: b.name, title: d.title.startsWith("i18n:") ? "(untitled)" : d.title, chunks: d.chunks, addedAt: d.addedAt })))
				.filter((d) => d.title.toLowerCase().includes(match));
			const offset = params.offset ?? 0;
			const page = all.slice(offset, offset + LIST_PAGE);
			const lines = page.map((d) => `- ${d.base} / ${d.title} (${d.chunks} chunks, added ${d.addedAt.slice(0, 10)})`);
			const rest = all.length - offset - page.length;
			const text = page.length ? [`${all.length} documents`, ...lines, ...(rest > 0 ? [`${rest} more: call again with offset ${offset + page.length}`] : [])].join("\n") : "No documents found.";
			return { content: [{ type: "text", text }], details: { total: all.length } };
		},
	});

	// A static section, not a returned `systemPrompt`: that would freeze the prompt and hide sections added after it.
	ctx.context.provide(() => {
		const bases = service.list().filter((b) => b.chunkCount > 0);
		if (!bases.length) return undefined;
		const list = bases.map((b) => `- ${b.id}: ${b.name}${b.description ? ` — ${b.description}` : ""}`).join("\n");
		return { static: { sections: { knowledge: `Knowledge bases available via knowledge_search:\n${list}` } } };
	});
}
