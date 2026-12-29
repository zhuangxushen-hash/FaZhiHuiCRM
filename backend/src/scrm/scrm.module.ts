import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LiveCode } from './live-code.entity';
import { ChannelTracking } from './channel-tracking.entity';
import { ClientTag } from './client-tag.entity';
import { ClientTagRelation } from './client-tag-relation.entity';
import { ScriptLibrary } from './script-library.entity';
import { ReachTask } from './reach-task.entity';
import { ChatArchive } from './chat-archive.entity';
import { ChatConversation } from './chat-conversation.entity';
import { ChatArchiveConfig } from './chat-archive-config.entity';
import { Lead } from '../lead/lead.entity';
import { FollowUp } from '../lead/follow-up.entity';
import { Case } from '../case/case.entity';
import { User } from '../user/user.entity';

import { LiveCodeService } from './live-code.service';
import { LiveCodeController } from './live-code.controller';
import { ChannelTrackingService } from './channel-tracking.service';
import { ChannelTrackingController } from './channel-tracking.controller';
import { ClientTagService } from './client-tag.service';
import { ClientTagController } from './client-tag.controller';
import { ScriptLibraryService } from './script-library.service';
import { ScriptLibraryController } from './script-library.controller';
import { SidebarService } from './sidebar.service';
import { SidebarController } from './sidebar.controller';
import { ReachTaskService } from './reach-task.service';
import { ReachTaskController } from './reach-task.controller';
import { ChatArchiveService } from './chat-archive.service';
import { ChatArchiveController } from './chat-archive.controller';
import { ChatConversationService } from './chat-conversation.service';
import { ChatConversationController } from './chat-conversation.controller';
import { ChatArchiveConfigService } from './chat-archive-config.service';
import { ChatArchiveConfigController } from './chat-archive-config.controller';
import { ChatArchiveSyncService } from './chat-archive-sync.service';
import { ChatArchiveSyncScheduler } from './chat-archive-sync.scheduler';
import { QwProjectClient } from './qw-project.client';
import { ScrmContact } from './contact/contact.entity';
import { ContactService } from './contact/contact.service';
import { ContactController } from './contact/contact.controller';

import { ComplianceModule } from '../compliance/compliance.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      LiveCode,
      ChannelTracking,
      ClientTag,
      ClientTagRelation,
      ScriptLibrary,
      ReachTask,
      ChatArchive,
      ChatConversation,
      ChatArchiveConfig,
      ScrmContact,
      Lead,
      FollowUp,
      Case,
      User,
    ]),
    ComplianceModule,
    AuditModule,
  ],
  providers: [
    LiveCodeService,
    ChannelTrackingService,
    ClientTagService,
    ScriptLibraryService,
    SidebarService,
    ReachTaskService,
    ChatArchiveService,
    ChatConversationService,
    ChatArchiveConfigService,
    ChatArchiveSyncService,
    ChatArchiveSyncScheduler,
    QwProjectClient,
    ContactService,
  ],
  controllers: [
    LiveCodeController,
    ChannelTrackingController,
    ClientTagController,
    ScriptLibraryController,
    SidebarController,
    ReachTaskController,
    ChatArchiveController,
    ChatConversationController,
    ChatArchiveConfigController,
    ContactController,
  ],
})
export class ScrmModule {}
