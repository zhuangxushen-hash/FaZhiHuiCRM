import { Injectable, Logger } from '@nestjs/common';
import { SENTIMENT_ACCOUNT_GUARD } from '../sentiment.constants';

/**
 * 账号守卫：跟踪每个 Profile 的风控命中次数，连续触发后自动进入冷却期
 * - 连续命中 VERIFICATION_REQUIRED / ACCOUNT_RESTRICTED / LOGIN_EXPIRED 达阈值 → 自动降权
 * - 降权后冷却时间按指数退避：15m → 30m → 60m → 120m ... 上限 360m
 * - 冷却期内该账号被视为不可用，Runner 会自动尝试切同平台的其他账号
 * - 成功跑通后风控计数清零
 *
 * 纯内存实现，进程重启后所有守卫状态重置（可接受，因为进程重启本身就是一次强冷却）。
 */
export type RestrictedCode =
  | 'VERIFICATION_REQUIRED'
  | 'ACCOUNT_RESTRICTED'
  | 'LOGIN_EXPIRED';

interface GuardState {
  // 连续命中风控的次数
  restrictedCount: number;
  // 冷却到期时间戳；0 表示不在冷却中
  cooldownUntil: number;
  // 最后一次成功采集时间戳，用于判定是否可以清零
  lastSuccessAt: number;
}

@Injectable()
export class AccountGuardService {
  private readonly logger = new Logger(AccountGuardService.name);
  private readonly states = new Map<string, GuardState>();

  // 判定某账号当前是否处于冷却期
  isCoolingDown(profileKey: string): { cooling: boolean; remainingMs: number } {
    const state = this.states.get(profileKey);
    if (!state || state.cooldownUntil <= 0) {
      return { cooling: false, remainingMs: 0 };
    }
    const remaining = state.cooldownUntil - Date.now();
    if (remaining <= 0) {
      // 冷却期已过，自动解封
      state.cooldownUntil = 0;
      state.restrictedCount = 0;
      this.logger.log(`Profile ${profileKey} 冷却期已过，自动解封`);
      return { cooling: false, remainingMs: 0 };
    }
    return { cooling: true, remainingMs: remaining };
  }

  // 登记一次风控命中；达到阈值后自动置冷却
  markRestricted(profileKey: string, code: RestrictedCode): void {
    const state = this.states.get(profileKey) || {
      restrictedCount: 0,
      cooldownUntil: 0,
      lastSuccessAt: 0,
    };
    state.restrictedCount += 1;
    this.states.set(profileKey, state);

    if (state.restrictedCount >= SENTIMENT_ACCOUNT_GUARD.RESTRICTED_THRESHOLD) {
      const cooldownMs = this.calculateCooldownMs(state.restrictedCount);
      state.cooldownUntil = Date.now() + cooldownMs;
      this.logger.warn(
        `Profile ${profileKey} 连续 ${state.restrictedCount} 次风控（${code}），进入冷却 ${Math.round(cooldownMs / 60000)} 分钟`,
      );
    } else {
      this.logger.debug(
        `Profile ${profileKey} 风控计数 +1（${state.restrictedCount}/${SENTIMENT_ACCOUNT_GUARD.RESTRICTED_THRESHOLD}），尚未达冷却阈值`,
      );
    }
  }

  // 登记一次成功采集，风控计数清零（允许"浪子回头"）
  markSuccess(profileKey: string): void {
    const state = this.states.get(profileKey);
    if (!state) {
      this.states.set(profileKey, {
        restrictedCount: 0,
        cooldownUntil: 0,
        lastSuccessAt: Date.now(),
      });
      return;
    }
    if (state.restrictedCount > 0 || state.cooldownUntil > 0) {
      this.logger.log(`Profile ${profileKey} 采集成功，清零风控计数（原 ${state.restrictedCount} 次）`);
    }
    state.restrictedCount = 0;
    state.cooldownUntil = 0;
    state.lastSuccessAt = Date.now();
  }

  // 主动清除冷却（账号在运营端被人工解封时调用）
  clearCooldown(profileKey: string): void {
    const state = this.states.get(profileKey);
    if (state && (state.cooldownUntil > 0 || state.restrictedCount > 0)) {
      this.logger.log(`Profile ${profileKey} 冷却已人工清除`);
      state.cooldownUntil = 0;
      state.restrictedCount = 0;
    }
  }

  private calculateCooldownMs(restrictedCount: number): number {
    // 阈值 3 次时 15 分钟起，每多一次退避倍率，上限 6 小时
    const steps = Math.max(1, restrictedCount - SENTIMENT_ACCOUNT_GUARD.RESTRICTED_THRESHOLD + 1);
    const minutes = Math.min(
      SENTIMENT_ACCOUNT_GUARD.COOLDOWN_MAX_MINUTES,
      SENTIMENT_ACCOUNT_GUARD.COOLDOWN_MINUTES_BASE *
        Math.pow(SENTIMENT_ACCOUNT_GUARD.COOLDOWN_BACKOFF_FACTOR, steps - 1),
    );
    return minutes * 60_000;
  }
}
