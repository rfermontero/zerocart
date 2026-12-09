import { Hono } from "hono";
import type { Env } from "../../env";

export default new Hono<{ Bindings: Env }>();
