import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { platform } from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { chromium } from 'playwright';
import { SentimentAiSetting } from '../entities/sentiment-ai-setting.entity';
import { SentimentProxy } from '../entities/sentiment-proxy.entity';
import { SentimentSetting } from '../entities/sentiment-setting.entity';
import { decryptSecret, encryptSecret } from '../utils/sentiment-crypto.util';

const execFileAsync = promisify(execFile);

// 单项诊断结果
interface DiagnosticCheck {
  key: string;
  label: string;
  status: 'ok' | 'warn' | 'fail';
  message: string;
}

/**
 * 运行环境诊断
 * 对照原项目 doctor 的自检思路，检查采集链路依赖的运行时、密钥、数据库、浏览器、目录、OCR 与配置状态。
 * 只读检查，不修改任何业务数据；fail 表示当前环境无法正常采集，warn 表示功能可用但配置不完整。
 */
@Injectable()
export class DiagnosticsService {
  private readonly logger = new Logger(DiagnosticsService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @InjectRepository(SentimentAiSetting)
    private readonly aiSettingRepository: Repository<SentimentAiSetting>,
    @InjectRepository(SentimentProxy)
    private readonly proxyRepository: Repository<SentimentProxy>,
    @InjectRepository(SentimentSetting)
    private readonly settingRepository: Repository<SentimentSetting>,
  ) {}

  // 执行全部检查
  async run(organizationId: string): Promise<Record<string, any>> {
    const checks: DiagnosticCheck[] = [
      this.checkRuntime(),
      this.checkSecret(),
      await this.checkDatabase(),
      this.checkBrowser(),
      this.checkWritableDir(
        'profile_dir',
        '浏览器 Profile 目录',
        process.env.SENTIMENT_PROFILE_DIR || join(process.cwd(), 'sentiment-profiles'),
      ),
      this.checkWritableDir(
        'avatar_dir',
        '头像缓存目录',
        process.env.SENTIMENT_AVATAR_DIR || join(process.cwd(), 'sentiment-avatars'),
      ),
      await this.checkOcr(),
      await this.checkAi(organizationId),
      await this.checkMail(organizationId),
      await this.checkProxy(),
    ];
    return {
      ok: checks.every((item) => item.status !== 'fail'),
      checked_at: new Date(),
      checks,
    };
  }

  // 运行时版本：better-sqlite3 与 Playwright 都有 Node 版本要求
  private checkRuntime(): DiagnosticCheck {
    const major = Number(process.version.replace('v', '').split('.')[0]);
    return {
      key: 'runtime',
      label: '运行时',
      status: major >= 20 ? 'ok' : 'fail',
      message: `Node ${process.version}（${platform()}），${major >= 20 ? '版本满足要求' : '版本过低，请升级到 20 以上'}`,
    };
  }

  // 加密密钥：缺失或不一致时账号 Cookie、SMTP 密码、代理地址都无法解密
  private checkSecret(): DiagnosticCheck {
    if (!process.env.SENTIMENT_SECRET_KEY) {
      return {
        key: 'secret',
        label: '加密密钥',
        status: 'fail',
        message: '未配置 SENTIMENT_SECRET_KEY，账号凭据无法加解密',
      };
    }
    try {
      const sample = `diagnostics-${Date.now()}`;
      if (decryptSecret(encryptSecret(sample)) !== sample) {
        throw new Error('加解密结果不一致');
      }
      return {
        key: 'secret',
        label: '加密密钥',
        status: 'ok',
        message: 'SENTIMENT_SECRET_KEY 已配置且加解密正常，部署后请保持不变',
      };
    } catch (error) {
      return {
        key: 'secret',
        label: '加密密钥',
        status: 'fail',
        message: `密钥不可用：${(error as Error).message}`,
      };
    }
  }

  // 数据库连通性
  private async checkDatabase(): Promise<DiagnosticCheck> {
    try {
      await this.dataSource.query('SELECT 1');
      return {
        key: 'database',
        label: '数据库',
        status: 'ok',
        message: '数据库连接正常',
      };
    } catch (error) {
      return {
        key: 'database',
        label: '数据库',
        status: 'fail',
        message: `数据库连接失败：${(error as Error).message}`,
      };
    }
  }

  // 浏览器内核：Playwright 自带的 Chromium 是否已安装
  private checkBrowser(): DiagnosticCheck {
    try {
      const executable = chromium.executablePath();
      if (executable && existsSync(executable)) {
        return {
          key: 'browser',
          label: '采集浏览器',
          status: 'ok',
          message: 'Chromium 已安装',
        };
      }
      return {
        key: 'browser',
        label: '采集浏览器',
        status: 'fail',
        message: '未找到 Chromium，请执行 npx playwright install chromium',
      };
    } catch (error) {
      return {
        key: 'browser',
        label: '采集浏览器',
        status: 'fail',
        message: `浏览器检查失败：${(error as Error).message}`,
      };
    }
  }

  // 目录可写性：Profile 与头像缓存都需要落盘
  private checkWritableDir(key: string, label: string, dir: string): DiagnosticCheck {
    try {
      mkdirSync(dir, { recursive: true });
      const probe = join(dir, `.diagnostics-${Date.now()}.tmp`);
      writeFileSync(probe, 'ok');
      unlinkSync(probe);
      return { key, label, status: 'ok', message: `目录可写：${dir}` };
    } catch (error) {
      return {
        key,
        label,
        status: 'fail',
        message: `目录不可写：${(error as Error).message}`,
      };
    }
  }

  // OCR：macOS 用系统 Vision，Linux 需要 OCR_COMMAND 或 tesseract
  private async checkOcr(): Promise<DiagnosticCheck> {
    if (platform() === 'darwin') {
      const swiftReady = existsSync('/usr/bin/swift');
      return {
        key: 'ocr',
        label: '封面文字识别',
        status: swiftReady ? 'ok' : 'warn',
        message: swiftReady
          ? '使用 macOS Vision 识别封面文字'
          : '未找到 swift，封面文字识别不可用',
      };
    }
    if (process.env.OCR_COMMAND) {
      return {
        key: 'ocr',
        label: '封面文字识别',
        status: 'ok',
        message: '已通过 OCR_COMMAND 指定识别命令',
      };
    }
    try {
      await execFileAsync('which', ['tesseract']);
      return {
        key: 'ocr',
        label: '封面文字识别',
        status: 'ok',
        message: '已检测到 tesseract',
      };
    } catch {
      return {
        key: 'ocr',
        label: '封面文字识别',
        status: 'warn',
        message: '未检测到 tesseract，请安装或配置 OCR_COMMAND',
      };
    }
  }

  // AI 接入：启用的接入是否具备可用密钥
  private async checkAi(organizationId: string): Promise<DiagnosticCheck> {
    if (!organizationId) {
      return {
        key: 'ai',
        label: 'AI 接入',
        status: 'warn',
        message: '当前账号未绑定组织，无法统计 AI 接入',
      };
    }
    const rows = await this.aiSettingRepository.find({
      where: { organization_id: organizationId },
    });
    const enabled = rows.filter((item) => item.enabled);
    if (enabled.length === 0) {
      return {
        key: 'ai',
        label: 'AI 接入',
        status: 'warn',
        message: '未启用自配模型，AI 初筛使用系统默认模型',
      };
    }
    const ready = enabled.filter(
      (item) => item.base_url && item.model && item.api_key_encrypted,
    );
    if (ready.length === 0) {
      return {
        key: 'ai',
        label: 'AI 接入',
        status: 'fail',
        message: '已启用接入但未填全地址、模型与密钥',
      };
    }
    const failed = ready.filter((item) => item.last_test_status === 'failed');
    return {
      key: 'ai',
      label: 'AI 接入',
      status: failed.length ? 'warn' : 'ok',
      message: failed.length
        ? `${ready.length} 套接入可用，${failed.length} 套最近测试失败`
        : `${ready.length} 套接入已配置`,
    };
  }

  // 邮件外发配置
  private async checkMail(organizationId: string): Promise<DiagnosticCheck> {
    if (!organizationId) {
      return {
        key: 'mail',
        label: '邮件外发',
        status: 'warn',
        message: '当前账号未绑定组织，无法统计邮件配置',
      };
    }
    const setting = await this.settingRepository.findOne({
      where: { organization_id: organizationId },
    });
    const ready = !!(
      setting &&
      setting.enabled &&
      setting.smtp_host &&
      setting.smtp_user &&
      setting.smtp_password_encrypted
    );
    return {
      key: 'mail',
      label: '邮件外发',
      status: ready ? 'ok' : 'warn',
      message: ready ? 'SMTP 配置完整且已启用' : 'SMTP 未配置或未启用，报告暂不能外发',
    };
  }

  // 代理资源：无可用代理时任务直连
  private async checkProxy(): Promise<DiagnosticCheck> {
    const total = await this.proxyRepository.count();
    const active = await this.proxyRepository.count({ where: { status: 'active' } });
    if (total === 0) {
      return {
        key: 'proxy',
        label: '采集代理',
        status: 'warn',
        message: '未配置代理，任务全部直连采集',
      };
    }
    return {
      key: 'proxy',
      label: '采集代理',
      status: active > 0 ? 'ok' : 'warn',
      message: `共 ${total} 个代理，可用 ${active} 个`,
    };
  }
}
