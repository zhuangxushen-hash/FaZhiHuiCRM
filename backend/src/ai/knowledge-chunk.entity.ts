import { Entity, PrimaryGeneratedColumn, Column } from 'typeorm';

/** 知识切片 + 向量（embedding 以 JSON 数组字符串存储，检索时应用层算余弦相似度）。 */
@Entity('knowledge_chunk')
export class KnowledgeChunk {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  docId: string;

  @Column({ type: 'int' })
  idx: number;

  @Column('text')
  content: string;

  @Column('text', { nullable: true })
  embedding: string; // JSON 浮点数组字符串
}
