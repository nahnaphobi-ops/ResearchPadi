import { Router } from 'express';
import * as adminController from '../controllers/admin.controller.js';
import { requireAdmin } from '../middleware/admin.middleware.js';
import * as reviews from '../controllers/reviews.controller.js';
import * as aiReview from '../controllers/ai-review.controller.js';
import * as reviewerApplications from '../controllers/reviewer-applications.controller.js';
import * as finalCheck from '../controllers/final-check.controller.js';

const router = Router();

// Admins sign in through the normal phone login (/api/auth); see lib/admins.

// Dashboard
router.get('/overview', requireAdmin, adminController.getOverview);
router.get('/system', requireAdmin, adminController.getSystemMetrics);

// Users
router.get('/users', requireAdmin, adminController.getUsers);
router.get('/users/:id', requireAdmin, adminController.getUserDetail);

// Financials
router.get('/transactions', requireAdmin, adminController.getTransactions);
router.get('/subscriptions', requireAdmin, adminController.getSubscriptions);

// Papers
router.get('/papers', requireAdmin, adminController.getPapers);
router.post('/papers/:id/review', requireAdmin, adminController.approvePaper);

// Final check (v2 papers and flagged care studies wait here until an admin releases them)
router.get('/final-check', requireAdmin, finalCheck.list);
router.get('/final-check/:id', requireAdmin, finalCheck.detail);
router.post('/final-check/:id/release', requireAdmin, finalCheck.release);
router.put('/final-check/:id/content', requireAdmin, finalCheck.saveEdit);
router.post('/final-check/:id/refund', requireAdmin, finalCheck.refund);
router.post('/final-check/:id/retry', requireAdmin, finalCheck.retry);
router.put('/final-check/:id/privacy-flags/:flagId', requireAdmin, finalCheck.resolveFlag);

// AI review: re-run, or compare supervisor models on one paper
router.post('/papers/:id/ai-review', requireAdmin, aiReview.adminStart);
router.get('/papers/:id/ai-review', requireAdmin, aiReview.adminForPaper);
router.get('/ai-review/compare', requireAdmin, aiReview.adminCompareList);
router.get('/ai-review/compare/:group', requireAdmin, aiReview.adminCompareGroup);

// Content
router.get('/workspaces', requireAdmin, adminController.getWorkspaces);
router.get('/knowledge-base', requireAdmin, adminController.getKnowledgeBase);

// Monitoring
router.get('/audit-logs', requireAdmin, adminController.getAuditLogs);
router.get('/ai-usage', requireAdmin, adminController.getAiUsage);

// Human supervisor reviews
router.get('/reviews', requireAdmin, reviews.adminList);
router.post('/reviews/:id/assign', requireAdmin, reviews.adminAssign);
router.post('/reviews/:id/cancel', requireAdmin, reviews.adminCancel);
router.post('/reviewers', requireAdmin, reviews.adminAddReviewer);
router.patch('/reviewers/:userId', requireAdmin, reviews.adminSetReviewerActive);
router.patch('/reviewers/:userId/specialties', requireAdmin, reviews.adminSetReviewerSpecialties);
router.get('/reviewer-applications', requireAdmin, reviewerApplications.adminList);
router.post('/reviewer-applications/:id/approve', requireAdmin, reviewerApplications.adminApprove);
router.post('/reviewer-applications/:id/reject', requireAdmin, reviewerApplications.adminReject);

export default router;
