/**
 * The sample course the user manual is written around: 1 course, 2 CLOs with
 * 2 behavioural objectives each, 5 activities, 5 students, all 25 scores.
 *
 *   npm run db:seed:manual                        # taught by instructor1@cmas.local
 *   npm run db:seed:manual -- teacher@example.com # taught by an existing INSTRUCTOR
 *
 * Kept apart from seed.ts so CI and the tests, which count on that data, never
 * see this course. The values and the results they produce are listed in
 * docs/markdown/user/manual-sample-data.md: change both together.
 *
 * Safe to re-run: a course that already exists is left exactly as it is. To
 * start over, delete the course in the app and run this again.
 */
import {
  ActivityType,
  AssessmentMethod,
  BloomLevel,
  GradingMethod,
  LevelSource,
  Prisma,
  PrismaClient,
  Role,
  SoloLevel,
} from "@prisma/client"
import { defaultBands } from "../app/server/src/lib/grade-ladder.js"

const prisma = new PrismaClient()

const PASS_CRITERIA = 60

const COURSE = {
  code: "90649901",
  name: "การเขียนโปรแกรมเบื้องต้น",
  nameEn: "Introduction to Programming",
  semester: 1,
  year: 2568,
  section: "01",
  credits: 3,
  lectureHours: 2,
  practiceHours: 2,
  selfStudyHours: 5,
  gradeMethod: GradingMethod.CRITERION_REFERENCED,
  passCriteria: PASS_CRITERIA,
  cloPassMark: 60,
  classTarget: 70,
}

/** Objective weights are shares of their CLO; CLO weights equal what the activities below imply. */
const CLOS = [
  {
    number: 1,
    description: "อธิบายแนวคิดพื้นฐานของการเขียนโปรแกรมได้",
    weight: 40,
    bloomLevel: BloomLevel.UNDERSTAND,
    soloLevel: SoloLevel.SURFACE,
    objectives: [
      { number: 1, description: "อธิบายตัวแปร ชนิดข้อมูล และตัวดำเนินการได้", weight: 50 },
      { number: 2, description: "อธิบายการทำงานของคำสั่งเงื่อนไขและการวนซ้ำได้", weight: 50 },
    ],
  },
  {
    number: 2,
    description: "ประยุกต์ใช้การเขียนโปรแกรมเพื่อแก้ปัญหาที่กำหนดได้",
    weight: 60,
    bloomLevel: BloomLevel.APPLY,
    soloLevel: SoloLevel.DEEP,
    objectives: [
      { number: 1, description: "เขียนฟังก์ชันตามข้อกำหนดที่ได้รับได้", weight: 50 },
      { number: 2, description: "พัฒนาโปรแกรมขนาดเล็กที่ทำงานได้ครบตามโจทย์", weight: 50 },
    ],
  },
]

/** maxScore equals weight, so a student's total is simply the sum of the scores. */
const ACTIVITIES = [
  {
    name: "แบบทดสอบย่อย",
    type: ActivityType.TEST,
    assessmentMethod: AssessmentMethod.QUIZ,
    criteriaNote: "ข้อสอบปรนัย 10 ข้อ ข้อละ 1 คะแนน",
    points: 10,
    passMark: 50,
    measures: { "1.1": 100 },
  },
  {
    name: "สอบกลางภาค",
    type: ActivityType.TEST,
    assessmentMethod: AssessmentMethod.EXAM,
    criteriaNote: "ข้อสอบอัตนัย",
    points: 30,
    passMark: 50,
    measures: { "1.1": 40, "1.2": 60 },
  },
  {
    name: "ปฏิบัติการเขียนฟังก์ชัน",
    type: ActivityType.LAB,
    assessmentMethod: AssessmentMethod.WORK,
    criteriaNote: "ตรวจผลการทำงานของโปรแกรมตามชุดทดสอบ",
    points: 20,
    passMark: 60,
    measures: { "2.1": 100 },
  },
  {
    name: "โครงงานย่อย",
    type: ActivityType.PROJECT,
    assessmentMethod: AssessmentMethod.RUBRIC,
    criteriaNote: "ประเมินชิ้นงานด้วยรูบริก",
    points: 20,
    passMark: 60,
    measures: { "2.2": 100 },
  },
  {
    name: "สอบปลายภาค",
    type: ActivityType.TEST,
    assessmentMethod: AssessmentMethod.EXAM,
    criteriaNote: "ข้อสอบอัตนัยและเขียนโปรแกรม",
    points: 20,
    passMark: 50,
    measures: { "2.1": 50, "2.2": 50 },
  },
]

/** Invented people. Scores are in the order of ACTIVITIES. */
const STUDENTS = [
  { studentCode: "68000001", name: "กานต์ ตัวอย่างดี", scores: [9, 27, 18, 18, 17] },
  { studentCode: "68000002", name: "ขวัญ ตั้งใจเรียน", scores: [8, 23, 16, 15, 14] },
  { studentCode: "68000003", name: "จิรา พอผ่าน", scores: [7, 20, 13, 13, 12] },
  // Passes the course (62) but not CLO 2 (50%): the case the manual explains.
  { studentCode: "68000004", name: "ชนะ เก่งทฤษฎี", scores: [8, 24, 11, 11, 8] },
  { studentCode: "68000005", name: "ดาว ต้องช่วยเหลือ", scores: [4, 13, 9, 8, 6] },
]

async function main() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to seed a production database. Unset NODE_ENV=production to proceed.")
  }

  const instructor = await findInstructor(process.argv[2])

  const { code, semester, year, section } = COURSE
  const existing = await prisma.course.findUnique({
    where: { code_semester_year_section: { code, semester, year, section } },
  })
  if (existing) {
    console.log(`Course ${code} already exists and was left unchanged.`)
    return
  }

  await prisma.$transaction((tx) => createCourse(tx, instructor.id), { timeout: 30_000 })
  console.log(`Created ${code} ${COURSE.name}, taught by ${instructor.email}.`)
}

/** A given address must already be an instructor: this script never changes a real account's role. */
async function findInstructor(email: string | undefined) {
  if (!email) {
    return prisma.user.upsert({
      where: { email: "instructor1@cmas.local" },
      update: {},
      create: {
        email: "instructor1@cmas.local",
        name: "อาจารย์ผู้สอน 1",
        role: Role.INSTRUCTOR,
        emailVerifiedAt: new Date(),
      },
    })
  }
  const user = await prisma.user.findUnique({ where: { email } })
  if (user?.role !== Role.INSTRUCTOR) {
    throw new Error(`${email} is not an INSTRUCTOR in this database. Sign in with it once first.`)
  }
  return user
}

async function createCourse(tx: Prisma.TransactionClient, instructorId: string) {
  const course = await tx.course.create({
    data: {
      ...COURSE,
      instructors: { create: { userId: instructorId } },
      gradeBands: { create: defaultBands("LETTER", COURSE.gradeMethod, PASS_CRITERIA) },
    },
  })

  const objectiveIds = new Map<string, string>() // "CLO.objective" → id
  for (const { objectives, ...clo } of CLOS) {
    const row = await tx.cLO.create({
      data: {
        ...clo,
        courseId: course.id,
        levelSource: LevelSource.MANUAL,
        objectives: { create: objectives },
      },
      include: { objectives: true },
    })
    for (const o of row.objectives) objectiveIds.set(`${clo.number}.${o.number}`, o.id)
  }

  const activityIds: string[] = []
  for (const [index, { points, measures, ...activity }] of ACTIVITIES.entries()) {
    const row = await tx.activity.create({
      data: {
        ...activity,
        courseId: course.id,
        order: index + 1,
        maxScore: points,
        weight: points,
        passScore: (points * activity.passMark) / 100,
        criteria: {
          create: Object.entries(measures).map(([key, weight]) => ({
            objectiveId: objectiveIds.get(key)!,
            weight,
          })),
        },
      },
    })
    activityIds.push(row.id)
  }

  for (const { scores, ...student } of STUDENTS) {
    await tx.student.create({
      data: {
        ...student,
        courseId: course.id,
        scores: {
          create: scores.map((score, i) => ({ activityId: activityIds[i]!, score })),
        },
      },
    })
  }
}

main()
  .catch((error) => {
    console.error("Manual seed failed:", error)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
