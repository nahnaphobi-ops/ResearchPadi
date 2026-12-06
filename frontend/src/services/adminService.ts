import adminApi from './adminApi';
import type { FinalCheckDetail, FinalCheckPaper } from '../types/admin';

export const adminService = {
  getOverview: async () => {
    const res = await adminApi.get('/admin/overview');
    return res.data;
  },

  getUsers: async (params?: { search?: string; institution_type?: string; page?: number; limit?: number }) => {
    const res = await adminApi.get('/admin/users', { params });
    return res.data;
  },

  getUserDetail: async (id: string) => {
    const res = await adminApi.get(`/admin/users/${id}`);
    return res.data;
  },

  getTransactions: async (params?: { status?: string; type?: string; page?: number; limit?: number }) => {
    const res = await adminApi.get('/admin/transactions', { params });
    return res.data;
  },

  getSubscriptions: async () => {
    const res = await adminApi.get('/admin/subscriptions');
    return res.data;
  },

  getPapers: async (params?: { status?: string; page?: number; limit?: number }) => {
    const res = await adminApi.get('/admin/papers', { params });
    return res.data;
  },

  getWorkspaces: async () => {
    const res = await adminApi.get('/admin/workspaces');
    return res.data;
  },

  getKnowledgeBase: async () => {
    const res = await adminApi.get('/admin/knowledge-base');
    return res.data;
  },

  // Final check: v2 papers wait here until an admin releases them.
  getFinalCheck: async (): Promise<{ papers: FinalCheckPaper[] }> => {
    const res = await adminApi.get('/admin/final-check');
    return res.data;
  },

  getFinalCheckDetail: async (id: string): Promise<FinalCheckDetail> => {
    const res = await adminApi.get(`/admin/final-check/${id}`);
    return res.data;
  },

  releasePaper: async (id: string) => {
    const res = await adminApi.post(`/admin/final-check/${id}/release`);
    return res.data;
  },

  saveFinalCheckEdit: async (id: string, content: string) => {
    const res = await adminApi.put(`/admin/final-check/${id}/content`, { content });
    return res.data;
  },

  refundHeldPaper: async (id: string): Promise<{ refund: 'refunded' | 'not_charged' }> => {
    const res = await adminApi.post(`/admin/final-check/${id}/refund`);
    return res.data;
  },

  retryHeldPaper: async (id: string) => {
    const res = await adminApi.post(`/admin/final-check/${id}/retry`);
    return res.data;
  },

  // A care study privacy flag: not a problem (cleared) or changed in the text (fixed).
  resolvePrivacyFlag: async (id: string, flagId: string, status: 'cleared' | 'fixed') => {
    const res = await adminApi.put(`/admin/final-check/${id}/privacy-flags/${flagId}`, { status });
    return res.data;
  },
};
