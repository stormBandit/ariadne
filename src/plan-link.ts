// Linking a plan to its published video, and promoting candidates to a test
// (PLAN.md "Phase P"), mounted at /api/plans. Not built yet.
import { Hono } from 'hono';
import type { PlanEnv } from './planner';

export const planLink = new Hono<PlanEnv>();
