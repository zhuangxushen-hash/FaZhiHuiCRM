import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Role } from './role.entity';
import { UserRole } from '../types';

@Injectable()
export class RoleService {
  constructor(
    @InjectRepository(Role)
    private roleRepository: Repository<Role>,
  ) {}

  async create(roleData: Partial<Role>): Promise<Role> {
    const role = this.roleRepository.create(roleData);
    return this.roleRepository.save(role);
  }

  async findAll(user: { role?: string; organization_id?: string }): Promise<Role[]> {
    // 超级管理员：跨组织查看全部角色（角色 code 全局唯一，避免角色归属组织与当前账号不一致时列表为空）
    if (user?.role === UserRole.SUPER_ADMIN) {
      return this.roleRepository.find({
        order: { created_at: 'DESC' },
      });
    }
    // 其他管理员：沿用原有逻辑，仅查看本组织角色
    return this.roleRepository.find({
      where: { organization_id: user?.organization_id },
      order: { created_at: 'DESC' },
    });
  }

  async findById(id: string): Promise<Role> {
    return this.roleRepository.findOne({ where: { id } });
  }

  async update(id: string, roleData: Partial<Role>): Promise<Role> {
    await this.roleRepository.update(id, roleData);
    return this.roleRepository.findOne({ where: { id } });
  }

  async delete(id: string): Promise<void> {
    await this.roleRepository.delete(id);
  }

  async toggleStatus(id: string): Promise<Role> {
    const role = await this.roleRepository.findOne({ where: { id } });
    role.status = !role.status;
    return this.roleRepository.save(role);
  }
}
