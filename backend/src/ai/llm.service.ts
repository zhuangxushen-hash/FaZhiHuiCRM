import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import axios from 'axios';
import { LlmConfig } from './llm-config.entity';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * 大模型统一封装层（OpenAI 兼容协议）。
 * - Chat：默认 DeepSeek（DEEPSEEK_API_KEY / DEEPSEEK_BASE_URL / DEEPSEEK_MODEL）
 * - Embedding：默认 OpenAI text-embedding-3-small（OPENAI_API_KEY / OPENAI_BASE_URL / OPENAI_EMBEDDING_MODEL）
 * 配置优先级：数据库 LlmConfig（enabled 行）> 环境变量。
 */
@Injectable()
export class LlmService {
  private readonly logger = new Logger(LlmService.name);

  constructor(
    @InjectRepository(LlmConfig)
    private readonly cfgRepo: Repository<LlmConfig>,
  ) {}

  private async chatCfg() {
    const row = await this.cfgRepo.findOne({ where: { enabled: true } });
    const env = {
      baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
      apiKey: process.env.DEEPSEEK_API_KEY || '',
      model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
    };
    if (row) {
      return {
        baseUrl: row.baseUrl || env.baseUrl,
        apiKey: row.apiKey || env.apiKey,
        model: row.chatModel || env.model,
      };
    }
    return env;
  }

  private async embedCfg() {
    const row = await this.cfgRepo.findOne({ where: { enabled: true } });
    const env = {
      baseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
      apiKey: process.env.OPENAI_API_KEY || '',
      model: process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small',
    };
    if (row) {
      return {
        baseUrl: row.baseUrl || env.baseUrl,
        apiKey: row.apiKey || env.apiKey,
        model: row.embeddingModel || env.model,
      };
    }
    return env;
  }

  async chat(messages: ChatMessage[], opts?: { temperature?: number; signal?: AbortSignal }): Promise<string> {
    const cfg = await this.chatCfg();
    if (!cfg.apiKey) {
      throw new Error('未配置大模型密钥（请在系统设置填写，或设置环境变量 DEEPSEEK_API_KEY）');
    }
    try {
      const resp = await axios.post(
        `${cfg.baseUrl}/chat/completions`,
        {
          model: cfg.model,
          messages,
          temperature: opts?.temperature ?? 0.7,
          stream: false,
        },
        {
          headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
          timeout: 60000,
          // 传入停止信号时，用户点击停止立即中断请求
          ...(opts?.signal ? { signal: opts.signal } : {}),
        },
      );
      return resp.data?.choices?.[0]?.message?.content ?? '';
    } catch (e: any) {
      this.logger.error('LlmService.chat error', e?.response?.data || e?.message);
      throw new Error('大模型调用失败：' + (e?.response?.data?.error?.message || e?.message || '未知错误'));
    }
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (!texts.length) return [];
    const cfg = await this.embedCfg();
    if (!cfg.apiKey) {
      throw new Error('未配置 Embedding 密钥（请设置环境变量 OPENAI_API_KEY）');
    }
    try {
      const resp = await axios.post(
        `${cfg.baseUrl}/embeddings`,
        { model: cfg.model, input: texts },
        {
          headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
          timeout: 60000,
        },
      );
      return resp.data.data
        .sort((a: any, b: any) => a.index - b.index)
        .map((d: any) => d.embedding);
    } catch (e: any) {
      this.logger.error('LlmService.embed error', e?.response?.data || e?.message);
      throw new Error('Embedding 调用失败：' + (e?.response?.data?.error?.message || e?.message || '未知错误'));
    }
  }
}
