import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import dotenv from 'dotenv';
import { CONFIG } from './config/index.js';
import authRoutes from './routes/auth.routes.js';
import papersRoutes from './routes/papers.routes.js';
import paymentsRoutes from './routes/payments.routes.js';
import subscriptionsRoutes from './routes/subscriptions.routes.js';
import workspaceRoutes from './routes/workspace.routes.js';
import adminRoutes from './routes/admin.routes.js';
import writingAssistRoutes from './routes/writing-assist.routes.js';
import blueprintRoutes from './routes/blueprint.routes.js';
import usageRoutes from './routes/usage.routes.js';
import sharedRoutes from './routes/shared.routes.js';
import careStudyRoutes from './routes/care-study.routes.js';
import reviewerApplicationRoutes from './routes/reviewer-applications.routes.js';
import { reviewsRouter, reviewDeskRouter } from './routes/reviews.routes.js';
import { healthCheck, liveness, readiness } from './controllers/health.controller.js';
import { metricsEndpoint } from './controllers/metrics.controller.js';
import { errorHandler } from './middleware/error.middleware.js';
import { requestLogger } from './middleware/request-logger.middleware.js';
import { createGlobalRateLimit } from './middleware/rate-limit.middleware.js';
import { clientIp } from './lib/client-ip.js';
import { Sentry, sentryEnabled } from './lib/sentry.js';

dotenv.config();

const app = express();

app.set('trust proxy', 1);
// Real visitor IP (Render's LB address otherwise); must run before rate limits.
app.use(clientIp);

function allowedOrigins(): string[] {
  const configured = (process.env.FRONTEND_URL || 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (CONFIG.NODE_ENV !== 'production') {
    for (const origin of ['http://localhost:5173', 'http://localhost:5174', 'http://127.0.0.1:5173']) {
      if (!configured.includes(origin)) configured.push(origin);
    }
  }
  return configured;
}

export const ORIGINS = allowedOrigins();

// Security
app.use(helmet({
  contentSecurityPolicy: CONFIG.NODE_ENV === 'production' ? undefined : false,
  crossOriginEmbedderPolicy: false,
}));
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || ORIGINS.includes(origin)) return callback(null, true);
    callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

// Compression — gzip/brotli for all responses
app.use(compression({
  filter: (req, res) => {
    if (req.headers['x-no-compression']) return false;
    return compression.filter(req, res);
  },
  level: 6,
  threshold: 1024,
}));

// Global rate limit: Redis-backed for distributed pods
app.use(createGlobalRateLimit());

app.use(express.json({
  limit: '10mb',
  verify: (req, _res, buf) => {
    (req as any).rawBody = buf;
  },
}));

// Request logging
app.use(requestLogger);

// API response caching for GET requests
if (CONFIG.NODE_ENV === 'production') {
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET') {
      res.setHeader('Cache-Control', 'private, no-store');
    }
    next();
  });
}

// Static asset caching headers
app.use('/assets', (req, res, next) => {
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  next();
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/papers', papersRoutes);
app.use('/api/payments', paymentsRoutes);
app.use('/api/subscriptions', subscriptionsRoutes);
app.use('/api/workspace', workspaceRoutes);
app.use('/api/shared', sharedRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/writing-assist', writingAssistRoutes);
app.use('/api/blueprints', blueprintRoutes);
app.use('/api/usage', usageRoutes);
app.use('/api/care-studies', careStudyRoutes);
app.use('/api/reviews', reviewsRouter);
app.use('/api/review-desk', reviewDeskRouter);
app.use('/api/reviewer-applications', reviewerApplicationRoutes);

// Health checks (no compression overhead)
app.get('/health', healthCheck);
app.get('/health/live', liveness);
app.get('/health/ready', readiness);

// Prometheus metrics
app.get('/metrics', metricsEndpoint);

app.get('/', (req, res) => {
  res.json({ message: 'ResearchPadi API is running' });
});

// Error handling. Sentry (when SENTRY_DSN is set) records 5xx errors, scrubbed; then our handler answers.
if (sentryEnabled()) Sentry.setupExpressErrorHandler(app);
app.use(errorHandler);

export default app;
