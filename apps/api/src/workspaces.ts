import { Router } from "express";
import type { Request } from "express";
import { z } from "zod";
import type { Pool } from "pg";
import { ApiError } from "./errors.js";
import type { AppLogger } from "./logger.js";
import { resolveSessionUserId, SESSION_COOKIE_NAME } from "./auth.js";
import { areUsersConnected } from "./connections.js";

const WorkspaceIdSchema = z.string().uuid();
const WorkspaceStateSchema = z.object({
  notes: z.string().max(1_000_000),
  tasks: z.array(z.tuple([z.string().trim().min(1).max(500), z.boolean()])).max(500),
  stickyCards: z.array(z.object({
    id: z.number(),
    x: z.number().min(-100_000).max(100_000),
    y: z.number().min(-100_000).max(100_000),
    text: z.string().max(10_000),
    bg: z.string().max(64),
  }).strict()).max(200),
  whiteboardSnapshot: z.string()
    .max(5_000_000)
    .startsWith("data:image/png;base64,")
    .nullable(),
}).strict();
const InviteMemberSchema = z.object({ userId: z.string().uuid() }).strict();

export function createWorkspacesRouter(
  database: Pool | undefined,
  logger: AppLogger,
  onMembersChanged?: (workspaceId: string) => void,
) {
  const router = Router();

  async function getUserId(request: Request): Promise<string> {
    if (!database) {
      throw new ApiError(503, "SERVICE_UNAVAILABLE", "Workspace sharing is not configured.");
    }
    try {
      const userId = await resolveSessionUserId(
        database,
        request.cookies?.[SESSION_COOKIE_NAME],
      );
      if (!userId) throw new ApiError(401, "UNAUTHENTICATED", "Sign in to access the workspace.");
      return userId;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      logger.error({
        errorName: error instanceof Error ? error.name : "UnknownError",
      }, "Failed to verify workspace session");
      throw new ApiError(503, "AUTHENTICATION_UNAVAILABLE", "Could not verify the current session.");
    }
  }

  router.get("/", async (request, response, next) => {
    try {
      const userId = await getUserId(request);
      const requestedWorkspaceId = request.query["workspaceId"];
      let workspaceId: string;

      if (typeof requestedWorkspaceId === "string" && requestedWorkspaceId) {
        const parsedId = WorkspaceIdSchema.safeParse(requestedWorkspaceId);
        if (!parsedId.success) {
          throw new ApiError(400, "INVALID_WORKSPACE_ID", "A valid workspace link is required.");
        }
        workspaceId = parsedId.data;
      } else {
        const created = await database!.query<{ id: string }>(
          `INSERT INTO app_workspaces (owner_user_id)
           VALUES ($1)
           ON CONFLICT (owner_user_id) DO UPDATE SET owner_user_id = EXCLUDED.owner_user_id
           RETURNING id`,
          [userId],
        );
        workspaceId = created.rows[0]!.id;
        await database!.query(
          `INSERT INTO app_workspace_members (workspace_id, user_id, role, invited_by)
           VALUES ($1, $2, 'owner', $2)
           ON CONFLICT (workspace_id, user_id) DO NOTHING`,
          [workspaceId, userId],
        );
      }

      const workspace = await database!.query<{
        id: string;
        ownerUserId: string;
        notes: string;
        tasks: [string, boolean][];
        stickyCards: Array<{ id: number; x: number; y: number; text: string; bg: string }>;
        whiteboardSnapshot: string | null;
        stateInitialized: boolean;
      }>(
        `SELECT workspace.id, workspace.owner_user_id AS "ownerUserId",
                workspace.notes, workspace.tasks, workspace.sticky_cards AS "stickyCards",
                workspace.whiteboard_snapshot AS "whiteboardSnapshot",
                workspace.state_initialized AS "stateInitialized"
         FROM app_workspaces workspace
         JOIN app_workspace_members membership
           ON membership.workspace_id = workspace.id AND membership.user_id = $2
         WHERE workspace.id = $1`,
        [workspaceId, userId],
      );
      const currentWorkspace = workspace.rows[0];
      if (!currentWorkspace) {
        throw new ApiError(403, "WORKSPACE_ACCESS_DENIED", "You have not been invited to this workspace.");
      }

      const members = await database!.query(
        `SELECT member.user_id AS id, member.role, member.created_at AS "createdAt",
                user_profile.display_name AS "displayName", user_profile.username, user_profile.avatar
         FROM app_workspace_members member
         JOIN app_users user_profile ON user_profile.id = member.user_id
         WHERE member.workspace_id = $1
         ORDER BY CASE WHEN member.role = 'owner' THEN 0 ELSE 1 END, member.created_at`,
        [workspaceId],
      );

      response.status(200).json({
        workspace: {
          ...currentWorkspace,
          state: currentWorkspace.stateInitialized
            ? {
                notes: currentWorkspace.notes,
                tasks: currentWorkspace.tasks,
                stickyCards: currentWorkspace.stickyCards,
                whiteboardSnapshot: currentWorkspace.whiteboardSnapshot,
              }
            : null,
          members: members.rows,
        },
      });
    } catch (error) {
      next(error);
    }
  });

  router.put("/:workspaceId/state", async (request, response, next) => {
    const parsedId = WorkspaceIdSchema.safeParse(request.params["workspaceId"]);
    const parsedState = WorkspaceStateSchema.safeParse(request.body);
    if (!parsedId.success || !parsedState.success) {
      next(new ApiError(400, "INVALID_WORKSPACE_STATE", "Workspace data is invalid."));
      return;
    }

    try {
      const userId = await getUserId(request);
      const result = await database!.query(
        `UPDATE app_workspaces workspace
         SET notes = $3, tasks = $4::jsonb, sticky_cards = $5::jsonb,
             whiteboard_snapshot = $6,
             state_initialized = true, updated_at = now()
         WHERE workspace.id = $1 AND workspace.owner_user_id = $2
           AND NOT workspace.state_initialized
           AND EXISTS (
             SELECT 1 FROM app_workspace_members member
             WHERE member.workspace_id = workspace.id AND member.user_id = $2
           )
         RETURNING workspace.id`,
        [
          parsedId.data,
          userId,
          parsedState.data.notes,
          JSON.stringify(parsedState.data.tasks),
          JSON.stringify(parsedState.data.stickyCards),
          parsedState.data.whiteboardSnapshot,
        ],
      );
      response.status(200).json({ initialized: Boolean(result.rowCount) });
    } catch (error) {
      next(error);
    }
  });

  router.post("/:workspaceId/members", async (request, response, next) => {
    const parsedId = WorkspaceIdSchema.safeParse(request.params["workspaceId"]);
    const parsedMember = InviteMemberSchema.safeParse(request.body);
    if (!parsedId.success || !parsedMember.success) {
      next(new ApiError(400, "INVALID_WORKSPACE_INVITE", "Choose a valid contact to invite."));
      return;
    }

    try {
      const userId = await getUserId(request);
      const workspace = await database!.query<{ owner_user_id: string }>(
        "SELECT owner_user_id FROM app_workspaces WHERE id = $1",
        [parsedId.data],
      );
      if (!workspace.rows[0]) {
        throw new ApiError(404, "WORKSPACE_NOT_FOUND", "This workspace could not be found.");
      }
      if (workspace.rows[0].owner_user_id !== userId) {
        throw new ApiError(403, "WORKSPACE_INVITE_FORBIDDEN", "Only the workspace owner can invite contacts.");
      }
      if (!(await areUsersConnected(database!, userId, parsedMember.data.userId))) {
        throw new ApiError(403, "WORKSPACE_CONTACT_REQUIRED", "You can only invite connected contacts.");
      }

      await database!.query(
        `INSERT INTO app_workspace_members (workspace_id, user_id, role, invited_by)
         VALUES ($1, $2, 'member', $3)
         ON CONFLICT (workspace_id, user_id) DO NOTHING`,
        [parsedId.data, parsedMember.data.userId, userId],
      );
      onMembersChanged?.(parsedId.data);
      response.status(200).json({ invited: true });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
