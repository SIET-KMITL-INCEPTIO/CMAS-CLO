/**
 * Data for the speed test (test/performance/perf-test.py), which runs this file itself:
 * one instructor and three courses of 50, 200 and 500 students, each with
 * 20 activities and every score filled in.
 *
 *   tsx test/performance/data/seed-perf.ts up     # (re)create, prints the ids as one JSON line
 *   tsx test/performance/data/seed-perf.ts down   # remove everything `up` and the test wrote
 *
 * Touches only the courses whose code is listed below and are taught by the
 * test instructor, so it can share a database with real courses.
 */
import { ActivityType, AssessmentMethod, PrismaClient, Role } from "@prisma/client"
import { defaultBands } from "../../../app/server/src/lib/grade-ladder.js"

const prisma = new PrismaClient()

const EMAIL = "perf-test@cmas.local"
const SIZES = [50, 200, 500] // 200 is the size NFR-01 names, 500 the one NFR-03 names
const ACTIVITY_COUNT = 20
const CLO_COUNT = 5
const MAX_SCORE = 10
const codeOf = (size: number) => `PERF-${size}`

async function down() {
  await prisma.course.deleteMany({
    where: {
      code: { in: SIZES.map(codeOf) },
      instructors: { some: { user: { email: EMAIL } } },
    },
  })
  await prisma.user.deleteMany({ where: { email: EMAIL } })
}

async function createCourse(size: number, userId: string) {
  const course = await prisma.course.create({
    data: {
      code: codeOf(size),
      name: `ทดสอบความเร็ว ${size} คน`,
      semester: 1,
      year: 2568,
      section: "01",
      passCriteria: 60,
      classTarget: 70,
      instructors: { create: { userId } },
      gradeBands: { create: defaultBands("LETTER", "CRITERION_REFERENCED", 60) },
      clos: {
        create: Array.from({ length: CLO_COUNT }, (_, i) => ({
          number: i + 1,
          description: `ผลลัพธ์การเรียนรู้ทดสอบข้อ ${i + 1}`,
          weight: 100 / CLO_COUNT,
          objectives: {
            create: [1, 2].map((number) => ({
              number,
              weight: 50,
              description: `จุดประสงค์ทดสอบ ${i + 1}.${number}`,
            })),
          },
        })),
      },
    },
    include: { clos: { include: { objectives: true } } },
  })
  const objectives = course.clos.flatMap((clo) => clo.objectives)

  const activities = await prisma.activity.createManyAndReturn({
    data: Array.from({ length: ACTIVITY_COUNT }, (_, i) => ({
      courseId: course.id,
      name: `กิจกรรม ${i + 1}`,
      type: ActivityType.TEST,
      assessmentMethod: AssessmentMethod.QUIZ,
      order: i + 1,
      maxScore: MAX_SCORE,
      weight: 100 / ACTIVITY_COUNT,
      passMark: 50,
    })),
    select: { id: true, order: true },
  })
  await prisma.assessmentCriteria.createMany({
    data: activities.map((a) => ({
      activityId: a.id,
      objectiveId: objectives[a.order % objectives.length]!.id,
      weight: 100,
    })),
  })

  const students = await prisma.student.createManyAndReturn({
    data: Array.from({ length: size }, (_, i) => ({
      courseId: course.id,
      studentCode: String(99_000_001 + i),
      name: `นักศึกษาทดสอบ ${i + 1}`,
    })),
    select: { id: true, studentCode: true },
  })
  // The import test writes (this + round) % 11, so every round changes every cell.
  await prisma.score.createMany({
    data: students.flatMap((s) =>
      activities.map((a) => ({
        studentId: s.id,
        activityId: a.id,
        score: (Number(s.studentCode) + a.order) % (MAX_SCORE + 1),
      })),
    ),
  })
  return course.id
}

async function up() {
  await down() // left over from a run that was killed
  const user = await prisma.user.create({
    data: {
      email: EMAIL,
      name: "ผู้สอนทดสอบความเร็ว",
      role: Role.INSTRUCTOR,
      emailVerifiedAt: new Date(),
    },
  })
  const courses: Record<string, string> = {}
  for (const size of SIZES) courses[size] = await createCourse(size, user.id)
  console.log(JSON.stringify({ userId: user.id, courses }))
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to run with production env.")
  const mode = process.argv[2]
  if (mode === "up") await up()
  else if (mode === "down") await down()
  else throw new Error("usage: tsx test/performance/data/seed-perf.ts up|down")
}

main()
  .catch((error) => {
    console.error("Perf seed failed:", error)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
