import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

/** 知识文档（RAG 源）。文本直接入库，切片存 knowledge_chunk。 */
@Entity('knowledge_doc')
export class KnowledgeDoc {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  title: string;

  @Column({ default: 'article' })
  type: string; // 'regulation' | 'precedent' | 'article' | 'upload'

  @Column({ nullable: true })
  source: string;

  @Column({ default: 0 })
  chunkCount: number;

  @Column({ default: 'pending' })
  status: string; // 'pending' | 'embedded'

  @CreateDateColumn()
  createdAt: Date;
}
