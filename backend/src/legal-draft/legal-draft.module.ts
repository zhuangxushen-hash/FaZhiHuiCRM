import { Module } from '@nestjs/common';
import { LegalDraftController } from './legal-draft.controller';
import { QwProjectClient } from './qwproject.client';

/**
 * 律师审核台模块。
 *
 * <p>不建业务表 —— 文书工单数据在 QwProject（业务员侧），本模块只做转发与权限收口。
 * 审核结果（正文版本、PDF、状态）通过 QwProject 的 integration 接口写回。</p>
 */
@Module({
  controllers: [LegalDraftController],
  providers: [QwProjectClient],
  exports: [QwProjectClient],
})
export class LegalDraftModule {}
