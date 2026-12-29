import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FadadaModule } from '../fadada/fadada.module';
import { ClientModule } from '../client/client.module';
import { SignTemplate } from '../fadada/sign-template.entity';
import { SignTemplateField } from '../fadada/sign-template-field.entity';
import { SigningCompliance } from '../compliance/signing-compliance.entity';
import { BatchContractJob } from './batch-job.entity';
import { BatchContractItem } from './batch-item.entity';
import { BatchContractService } from './batch-contract.service';
import { BatchContractController } from './batch-contract.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      BatchContractJob,
      BatchContractItem,
      SignTemplate,
      SignTemplateField,
      SigningCompliance,
    ]),
    FadadaModule,
    ClientModule,
  ],
  providers: [BatchContractService],
  controllers: [BatchContractController],
  exports: [BatchContractService],
})
export class BatchContractModule {}
