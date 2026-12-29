import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { KnowledgeDoc } from './knowledge-doc.entity';
import { KnowledgeChunk } from './knowledge-chunk.entity';
import { LlmService, ChatMessage } from './llm.service';

function cosine(a: number[], b: number[]): number {
  if (!a?.length || !b?.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

@Injectable()
export class KnowledgeService {
  private readonly logger = new Logger(KnowledgeService.name);

  constructor(
    @InjectRepository(KnowledgeDoc)
    private readonly docRepo: Repository<KnowledgeDoc>,
    @InjectRepository(KnowledgeChunk)
    private readonly chunkRepo: Repository<KnowledgeChunk>,
    private readonly llm: LlmService,
  ) {}

  /** 文本切片：按长度切分并保留 overlap */
  splitText(text: string, size = 500, overlap = 50): string[] {
    const clean = (text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    const res: string[] = [];
    let start = 0;
    while (start < clean.length) {
      res.push(clean.slice(start, start + size));
      start += size - overlap;
    }
    return res;
  }

  /** 上传文档 → 切片 → Embedding → 入库 */
  async uploadDoc(input: {
    title: string;
    content: string;
    type?: string;
    source?: string;
  }): Promise<KnowledgeDoc> {
    const { title, content, type = 'upload', source } = input;
    const chunks = this.splitText(content);
    if (!chunks.length) throw new Error('文档内容为空或切片失败');
    const doc = this.docRepo.create({ title, type, source, chunkCount: chunks.length, status: 'pending' });
    const saved = await this.docRepo.save(doc);
    const embeddings = await this.llm.embed(chunks);
    const entities = chunks.map((c, i) =>
      this.chunkRepo.create({
        docId: saved.id,
        idx: i,
        content: c,
        embedding: JSON.stringify(embeddings[i] || []),
      }),
    );
    await this.chunkRepo.save(entities);
    saved.status = 'embedded';
    await this.docRepo.save(saved);
    return saved;
  }

  async listDocs(): Promise<KnowledgeDoc[]> {
    return this.docRepo.find({ order: { createdAt: 'DESC' } });
  }

  /** RAG 问答：问题向量化 → topK 相似切片 → 拼接上下文 → LLM 生成 */
  async ask(
    question: string,
    topK = 5,
  ): Promise<{ answer: string; sources: { docId: string; title: string; snippet: string }[] }> {
    if (!question?.trim()) return { answer: '请输入问题', sources: [] };
    let qvec: number[];
    try {
      qvec = (await this.llm.embed([question]))[0];
    } catch (e) {
      this.logger.error('KnowledgeService.ask embed failed', e);
      return { answer: 'Embedding 服务不可用，请检查 OPENAI_API_KEY 配置。', sources: [] };
    }
    const chunks = await this.chunkRepo.find();
    const scored = chunks
      .map((c) => {
        try {
          const v = JSON.parse(c.embedding || '[]');
          return { c, s: v.length ? cosine(qvec, v) : 0 };
        } catch {
          return { c, s: 0 };
        }
      })
      .sort((a, b) => b.s - a.s)
      .slice(0, topK);
    const context = scored.map((x) => x.c.content).join('\n---\n');
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content:
          '你是企业知识库助手。请仅基于以下「参考资料」回答用户问题，并在回答中标注信息来源。' +
          '若资料中无相关信息，请如实说明，不要编造。',
      },
      { role: 'user', content: `【参考资料】\n${context}\n\n【问题】${question}` },
    ];
    let answer = '';
    try {
      answer = await this.llm.chat(messages);
    } catch (e) {
      this.logger.error('KnowledgeService.ask chat failed', e);
      answer = '大模型调用失败，请检查密钥配置。';
    }
    const docIds = [...new Set(scored.map((x) => x.c.docId))];
    const docs = await this.docRepo.find({ where: { id: In(docIds) } });
    const titleMap = new Map<string, string>(
      docs.map((d) => [d.id, d.title] as [string, string]),
    );
    const sources = scored.map((x) => ({
      docId: x.c.docId,
      title: titleMap.get(x.c.docId) || '',
      snippet: x.c.content.slice(0, 80),
    }));
    return { answer, sources };
  }
}
