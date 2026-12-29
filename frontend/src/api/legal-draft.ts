import axios from './axios'

/** 文书审核（律师端）。数据在 QwProject，本模块只做转发。 */

export interface LdTenant {
  corpid: string
  name: string
  branchId: string
}

export interface LdCase {
  id: number
  caseNo: string
  corpid: string
  docType: string
  clientName: string
  initiatorUserid: string
  status: string
  rejectReason?: string
  createAt?: string
}

export interface LdEvent {
  id: number
  action: string
  operator: string
  detail: string
  createAt: string
}

export interface LdDetail {
  case: LdCase & { briefJson?: string }
  draft?: { id: number; version: number; content: string; pdfPath?: string }
  versions?: Array<{ id: number; version: number; operator: string; createAt: string }>
  events?: LdEvent[]
}

export const getTenants = () => axios.get('/legal-draft/tenants') as Promise<{ code: number; data: LdTenant[] }>

export const getPending = (corpid: string, status?: string) =>
  axios.get('/legal-draft/pending', { params: { corpid, status } }) as Promise<{ code: number; data: LdCase[] }>

export const getDetail = (id: number | string) =>
  axios.get(`/legal-draft/${id}`) as Promise<{ code: number } & LdDetail>

export const saveDraft = (id: number | string, content: string) =>
  axios.put(`/legal-draft/${id}/draft`, { content }) as Promise<{ code: number; version: number }>

export const approve = (id: number | string) =>
  axios.post(`/legal-draft/${id}/approve`) as Promise<{ code: number; pdf: string }>

export const reject = (id: number | string, reason: string) =>
  axios.post(`/legal-draft/${id}/reject`, { reason }) as Promise<{ code: number }>

export const pdfUrl = (id: number | string) => `/api/legal-draft/${id}/pdf`
