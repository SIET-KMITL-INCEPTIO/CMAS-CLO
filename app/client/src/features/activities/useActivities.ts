import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useRef } from "react"
import { courseKeys } from "../courses/useCourses.ts"
import { activitiesApi } from "./activities.api.ts"
import type { Activity, ActivityInput, Cell } from "./activity.types.ts"
import { withCells } from "./criteriaMath.ts"

export const activityKeys = {
  list: (courseId: string) => [...courseKeys.one(courseId), "activities"] as const,
  criteria: (courseId: string) => [...courseKeys.one(courseId), "criteria"] as const,
}

export const useActivityList = (courseId: string) =>
  useQuery({
    queryKey: activityKeys.list(courseId),
    queryFn: () => activitiesApi.list(courseId),
  })

/** The matrix: which activity measures which objective, and the sums the setup steps check. */
export const useCriteria = (courseId: string) =>
  useQuery({
    queryKey: activityKeys.criteria(courseId),
    queryFn: () => activitiesApi.criteria(courseId),
  })

/** Writes that replace the matrix run one at a time: the last one sent is the last one stored. */
const matrixScope = (courseId: string) => ({ id: `criteria:${courseId}` })

/**
 * Every activity write changes the list, the matrix, the step bar, the roster's
 * columns and the course's counts — all under the course's key.
 */
function useActivityWrite<A, R>(fn: (args: A) => Promise<R>, scope?: { id: string }) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: fn,
    ...(scope ? { scope } : {}),
    meta: { silent: true },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: courseKeys.all }),
  })
}

/**
 * The activity and the objectives it measures in one save: the activity first
 * (it needs its id), then the whole matrix with this activity's cells swapped
 * in — the API replaces the matrix as a whole (FR-44).
 *
 * If the links fail, a new activity is taken back: the form still says "add",
 * and its weight must not count against itself on the next try. If that fails
 * too, its id is kept so the next try updates it instead of adding a second one.
 */
export function useSaveActivity(courseId: string) {
  const halfSaved = useRef<string | null>(null)
  return useActivityWrite(
    async (a: {
      activityId: string | null
      body: ActivityInput | Partial<ActivityInput>
      /** objectiveId → % of the activity; null leaves the links alone. */
      links: Record<string, number> | null
    }) => {
      const id = a.activityId ?? halfSaved.current
      const saved = id
        ? await activitiesApi.update(id, a.body)
        : await activitiesApi.create(courseId, a.body as ActivityInput)
      try {
        if (a.links) await replaceLinks(courseId, saved.id, a.links)
      } catch (err) {
        if (!a.activityId)
          halfSaved.current = await activitiesApi.remove(saved.id).then(
            () => null,
            () => saved.id,
          )
        throw err
      }
      if (!a.activityId) halfSaved.current = null
      return saved
    },
    matrixScope(courseId),
  )
}

async function replaceLinks(courseId: string, activityId: string, links: Record<string, number>) {
  // Read the matrix now, not from the page: another tab may have changed it.
  const fresh = await activitiesApi.criteria(courseId)
  const cells: Cell[] = [
    ...fresh.cells.filter((c) => c.activityId !== activityId),
    ...Object.entries(links).map(([objectiveId, weight]) => ({ activityId, objectiveId, weight })),
  ]
  await activitiesApi.replaceCriteria(courseId, cells)
}

export const useDeleteActivity = () =>
  useActivityWrite((activityId: string) => activitiesApi.remove(activityId))

export const useDuplicateActivity = () =>
  useActivityWrite((activityId: string) => activitiesApi.duplicate(activityId))

/** Moves the rows at once, then reloads the truth. */
export function useReorderActivities(courseId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (order: string[]) => activitiesApi.reorder(courseId, order),
    meta: { silent: true },
    onMutate: (order) =>
      queryClient.setQueryData<Awaited<ReturnType<typeof activitiesApi.list>>>(
        activityKeys.list(courseId),
        (old) =>
          old && {
            ...old,
            activities: order.flatMap((id, i) => {
              const a = old.activities.find((x) => x.id === id)
              return a ? [{ ...a, order: i } as Activity] : []
            }),
          },
      ),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: courseKeys.all }),
  })
}

export const useSetWeightMode = (courseId: string) =>
  useActivityWrite((a: { mode: "MANUAL" | "GROUP"; weights?: Record<string, number> }) =>
    activitiesApi.setGroupWeights(courseId, a),
  )

/**
 * The matrix edited in place: always the whole matrix (FR-44). The cached matrix
 * takes the edit at once, so the next edit is built on it, and is reloaded only
 * after the last pending save: an earlier reload would drop the edits behind it.
 * The reload also undoes a refused save.
 */
export function useReplaceCriteria(courseId: string) {
  const queryClient = useQueryClient()
  const queryKey = activityKeys.criteria(courseId)
  const mutationKey = ["replace-criteria", courseId]
  return useMutation({
    mutationKey,
    scope: matrixScope(courseId),
    mutationFn: (cells: Cell[]) => activitiesApi.replaceCriteria(courseId, cells),
    meta: { silent: true },
    onMutate: (cells) => {
      // A reload still on its way would answer with the matrix from before this edit.
      void queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData<Awaited<ReturnType<typeof activitiesApi.criteria>>>(
        queryKey,
        (old) => old && withCells(old, cells),
      )
    },
    onSettled: () => {
      // This save still counts as pending here: more than one means another follows.
      if (queryClient.isMutating({ mutationKey }) > 1) return
      void queryClient.invalidateQueries({ queryKey: courseKeys.all })
    },
  })
}
