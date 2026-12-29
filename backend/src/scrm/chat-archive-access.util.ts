import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { UserRole } from '../types';

// 会话存档访问范围：非超管强制使用登录用户自己的组织；销售额外限制到本人
export interface ChatArchiveScope {
  organizationId?: string;
  employeeId?: string;
}

/**
 * 解析当前登录用户的访问范围
 * - super_admin：可显式传 org_id 过滤，不传则不限组织
 * - 其它角色：忽略传入的 org_id，强制使用登录用户所属组织
 * - sales：额外限定 employee_id 等于登录用户 id
 */
export function resolveChatArchiveScope(user: any, orgIdInput?: string): ChatArchiveScope {
  if (!user || !user.id) {
    throw new UnauthorizedException('未登录');
  }
  if (user.role === UserRole.SUPER_ADMIN) {
    return { organizationId: orgIdInput || undefined };
  }
  if (!user.organization_id) {
    throw new ForbiddenException('当前账号未归属组织，无法访问会话存档');
  }
  const scope: ChatArchiveScope = { organizationId: user.organization_id };
  if (user.role === UserRole.SALES) {
    scope.employeeId = user.id;
  }
  return scope;
}

/**
 * 校验单条记录是否在访问范围内，不匹配直接抛 403
 */
export function assertChatArchiveInScope(
  scope: ChatArchiveScope,
  record: { organization_id?: string; employee_id?: string } | null | undefined,
): void {
  if (scope.organizationId && record?.organization_id !== scope.organizationId) {
    throw new ForbiddenException('无权访问其他组织的会话存档');
  }
  if (scope.employeeId && record?.employee_id !== scope.employeeId) {
    throw new ForbiddenException('无权访问其他员工的会话存档');
  }
}
