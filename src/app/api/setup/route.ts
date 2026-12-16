import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { runInitialSeed } from "@/lib/seedData";

/**
 * 初回デプロイ時にテーブル作成・初期データ投入を行うための、1回限りの初期化エンドポイント。
 * CRON_SECRET で保護されており、何度呼び出しても安全(冪等)。
 */

const CREATE_TABLES_SQL = [
  `CREATE TABLE IF NOT EXISTS "Lesson" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "datetime" TIMESTAMP(3) NOT NULL,
    "instructorName" TEXT NOT NULL,
    "maxSlots" INTEGER NOT NULL DEFAULT 3,
    "location" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Lesson_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE TABLE IF NOT EXISTS "Booking" (
    "id" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "studentName" TEXT NOT NULL,
    "studentEmail" TEXT,
    "studentPhone" TEXT,
    "note" TEXT,
    "reminderSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Booking_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE TABLE IF NOT EXISTS "Admin" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Admin_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE INDEX IF NOT EXISTS "Lesson_datetime_idx" ON "Lesson"("datetime")`,
  `CREATE INDEX IF NOT EXISTS "Booking_lessonId_idx" ON "Booking"("lessonId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Admin_email_key" ON "Admin"("email")`,
  `DO $$ BEGIN
    ALTER TABLE "Booking" ADD CONSTRAINT "Booking_lessonId_fkey"
      FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END $$`,
  // 管理者が手動で予約を追加できるよう、既存DBのstudentEmailをNULL許可に変更(既にNULL許可なら何もしない)
  `ALTER TABLE "Booking" ALTER COLUMN "studentEmail" DROP NOT NULL`,
  // 既存DBに備考欄を追加(グループレッスンの予約にも体験会・個別レッスンと同様の備考欄を持たせる)
  `ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "note" TEXT`,
  // 体験会(管理者専用の参加者管理)
  `CREATE TABLE IF NOT EXISTS "TrialSession" (
    "id" TEXT NOT NULL,
    "datetime" TIMESTAMP(3) NOT NULL,
    "instructorName" TEXT NOT NULL,
    "maxSlots" INTEGER NOT NULL DEFAULT 3,
    "location" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TrialSession_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE TABLE IF NOT EXISTS "TrialParticipant" (
    "id" TEXT NOT NULL,
    "trialSessionId" TEXT NOT NULL,
    "studentName" TEXT NOT NULL,
    "studentEmail" TEXT NOT NULL,
    "note" TEXT,
    "reminderSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TrialParticipant_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE INDEX IF NOT EXISTS "TrialSession_datetime_idx" ON "TrialSession"("datetime")`,
  `CREATE INDEX IF NOT EXISTS "TrialParticipant_trialSessionId_idx" ON "TrialParticipant"("trialSessionId")`,
  `DO $$ BEGIN
    ALTER TABLE "TrialParticipant" ADD CONSTRAINT "TrialParticipant_trialSessionId_fkey"
      FOREIGN KEY ("trialSessionId") REFERENCES "TrialSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END $$`,
  // 個別レッスン(管理者専用、1回1名まで)
  `CREATE TABLE IF NOT EXISTS "IndividualLesson" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "datetime" TIMESTAMP(3) NOT NULL,
    "instructorName" TEXT NOT NULL,
    "location" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "IndividualLesson_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE TABLE IF NOT EXISTS "IndividualParticipant" (
    "id" TEXT NOT NULL,
    "individualLessonId" TEXT NOT NULL,
    "studentName" TEXT NOT NULL,
    "studentEmail" TEXT NOT NULL,
    "note" TEXT,
    "reminderSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "IndividualParticipant_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE INDEX IF NOT EXISTS "IndividualLesson_datetime_idx" ON "IndividualLesson"("datetime")`,
  `CREATE INDEX IF NOT EXISTS "IndividualParticipant_individualLessonId_idx" ON "IndividualParticipant"("individualLessonId")`,
  `DO $$ BEGIN
    ALTER TABLE "IndividualParticipant" ADD CONSTRAINT "IndividualParticipant_individualLessonId_fkey"
      FOREIGN KEY ("individualLessonId") REFERENCES "IndividualLesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END $$`,
  // 既存DBに場所欄を追加(体験会・個別レッスンにもグループレッスンと同様の場所欄を持たせる)
  `ALTER TABLE "TrialSession" ADD COLUMN IF NOT EXISTS "location" TEXT`,
  `ALTER TABLE "IndividualLesson" ADD COLUMN IF NOT EXISTS "location" TEXT`,
  // 生徒別ページで管理者が記入する進捗コメント欄(グループレッスン・個別レッスンのみ、体験会は対象外)
  `ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "comment" TEXT`,
  `ALTER TABLE "IndividualParticipant" ADD COLUMN IF NOT EXISTS "comment" TEXT`,
  // 生徒一覧をコメント更新順に並べ替えるためのタイムスタンプ
  `ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "commentUpdatedAt" TIMESTAMP(3)`,
  `ALTER TABLE "IndividualParticipant" ADD COLUMN IF NOT EXISTS "commentUpdatedAt" TIMESTAMP(3)`,
  // 次のレッスン案内メールを送信済みかどうかの記録
  `ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "nextLessonEmailSentAt" TIMESTAMP(3)`,
  // 体験会受講後のお礼メールを送信済みかどうかの記録
  `ALTER TABLE "TrialParticipant" ADD COLUMN IF NOT EXISTS "thankYouEmailSentAt" TIMESTAMP(3)`,
  // Lesson 3受講後のアンケート依頼メール(自動送信、翌日にcronで送信)を送信済みかどうかの記録
  `ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "lesson3SurveyEmailSentAt" TIMESTAMP(3)`,
  `ALTER TABLE "IndividualParticipant" ADD COLUMN IF NOT EXISTS "lesson3SurveyEmailSentAt" TIMESTAMP(3)`,
  // 個別レッスンの日程調整依頼(生徒に候補日を提示してもらい、管理者が確定する)
  `CREATE TABLE IF NOT EXISTS "ScheduleRequest" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "studentName" TEXT NOT NULL,
    "studentEmail" TEXT NOT NULL,
    "instructorName" TEXT,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "confirmedDatetime" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ScheduleRequest_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ScheduleRequest_token_key" ON "ScheduleRequest"("token")`,
  `CREATE INDEX IF NOT EXISTS "ScheduleRequest_token_idx" ON "ScheduleRequest"("token")`,
  `CREATE TABLE IF NOT EXISTS "ScheduleCandidate" (
    "id" TEXT NOT NULL,
    "scheduleRequestId" TEXT NOT NULL,
    "startDatetime" TIMESTAMP(3) NOT NULL,
    "endDatetime" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ScheduleCandidate_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE INDEX IF NOT EXISTS "ScheduleCandidate_scheduleRequestId_idx" ON "ScheduleCandidate"("scheduleRequestId")`,
  `DO $$ BEGIN
    ALTER TABLE "ScheduleCandidate" ADD CONSTRAINT "ScheduleCandidate_scheduleRequestId_fkey"
      FOREIGN KEY ("scheduleRequestId") REFERENCES "ScheduleRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END $$`,
  // ご入会案内(お礼とお振込み案内)メールを送信済みかどうかの記録
  `ALTER TABLE "TrialParticipant" ADD COLUMN IF NOT EXISTS "membershipEmailSentAt" TIMESTAMP(3)`,
  // デビューイベント(管理者が作成する開催枠)
  `CREATE TABLE IF NOT EXISTS "DebutEvent" (
    "id" TEXT NOT NULL,
    "startDatetime" TIMESTAMP(3) NOT NULL,
    "endDatetime" TIMESTAMP(3) NOT NULL,
    "venue" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DebutEvent_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE INDEX IF NOT EXISTS "DebutEvent_startDatetime_idx" ON "DebutEvent"("startDatetime")`,
  // デビューイベントの参加者(管理者が手動追加、または回答ページからの自動反映)
  `CREATE TABLE IF NOT EXISTS "DebutEventParticipant" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "studentName" TEXT NOT NULL,
    "studentEmail" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "source" TEXT NOT NULL DEFAULT 'admin',
    "respondedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DebutEventParticipant_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "DebutEventParticipant_eventId_studentEmail_key" ON "DebutEventParticipant"("eventId", "studentEmail")`,
  `CREATE INDEX IF NOT EXISTS "DebutEventParticipant_eventId_idx" ON "DebutEventParticipant"("eventId")`,
  `DO $$ BEGIN
    ALTER TABLE "DebutEventParticipant" ADD CONSTRAINT "DebutEventParticipant_eventId_fkey"
      FOREIGN KEY ("eventId") REFERENCES "DebutEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END $$`,
  // イベント出演案内メールの回答用トークン(公開回答ページ用)
  `CREATE TABLE IF NOT EXISTS "EventInviteResponse" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "studentName" TEXT NOT NULL,
    "studentEmail" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "participationAnswer" TEXT,
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EventInviteResponse_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "EventInviteResponse_token_key" ON "EventInviteResponse"("token")`,
  `CREATE INDEX IF NOT EXISTS "EventInviteResponse_token_idx" ON "EventInviteResponse"("token")`,
  `CREATE INDEX IF NOT EXISTS "EventInviteResponse_eventId_idx" ON "EventInviteResponse"("eventId")`,
  `DO $$ BEGIN
    ALTER TABLE "EventInviteResponse" ADD CONSTRAINT "EventInviteResponse_eventId_fkey"
      FOREIGN KEY ("eventId") REFERENCES "DebutEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END $$`,
  // 受講後アンケートの回答(管理画面の「受講後アンケート」ページに一覧表示)
  `CREATE TABLE IF NOT EXISTS "SurveyResponse" (
    "id" TEXT NOT NULL,
    "studentName" TEXT NOT NULL,
    "studentEmail" TEXT NOT NULL,
    "djName" TEXT NOT NULL,
    "joinStatus" TEXT NOT NULL,
    "lessonSufficiency" TEXT NOT NULL,
    "moreToLearn" TEXT,
    "wantsMoreLessons" TEXT NOT NULL,
    "improvements" TEXT,
    "message" TEXT,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SurveyResponse_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE INDEX IF NOT EXISTS "SurveyResponse_studentEmail_idx" ON "SurveyResponse"("studentEmail")`,
  // デビューイベント参加者一覧にDJネームを表示するため、アンケート回答時に反映する
  `ALTER TABLE "DebutEventParticipant" ADD COLUMN IF NOT EXISTS "djName" TEXT`,
  `ALTER TABLE "DebutEventParticipant" ADD COLUMN IF NOT EXISTS "instagramHandle" TEXT`,
  // 受講後アンケートの連絡方法設問(Instagram共有 or 引き続きメール希望)
  `ALTER TABLE "SurveyResponse" ADD COLUMN IF NOT EXISTS "contactPreference" TEXT`,
  `ALTER TABLE "SurveyResponse" ADD COLUMN IF NOT EXISTS "instagramHandle" TEXT`,
  // 講師一覧(レッスン・体験会・個別レッスン作成フォームの講師選択肢を管理する)
  `CREATE TABLE IF NOT EXISTS "Instructor" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Instructor_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Instructor_name_key" ON "Instructor"("name")`,
  // 「未定」は講師ではないため、講師一覧テーブルからは削除する(選択肢には別途残している)
  `DELETE FROM "Instructor" WHERE "name" = '未定'`,
  // レッスン・体験会の前日に講師へリマインドメールを送るための送信済みフラグ
  `ALTER TABLE "Lesson" ADD COLUMN IF NOT EXISTS "instructorReminderSentAt" TIMESTAMP(3)`,
  `ALTER TABLE "TrialSession" ADD COLUMN IF NOT EXISTS "instructorReminderSentAt" TIMESTAMP(3)`,
  // 空き枠があり中止扱いとなるレッスン・体験会について、講師へスタジオキャンセルを
  // リマインドした際の送信済みフラグ
  `ALTER TABLE "Lesson" ADD COLUMN IF NOT EXISTS "studioCancelReminderSentAt" TIMESTAMP(3)`,
  `ALTER TABLE "TrialSession" ADD COLUMN IF NOT EXISTS "studioCancelReminderSentAt" TIMESTAMP(3)`,
  // 個別レッスンにも、講師向けの登録時通知・前日リマインドを追加する
  `ALTER TABLE "IndividualLesson" ADD COLUMN IF NOT EXISTS "instructorReminderSentAt" TIMESTAMP(3)`,
  // 受講後アンケートから「デビュー後のレッスンを希望しますか？」の質問を廃止したため、
  // 新規回答では値を保存しなくなる(過去の回答データ保持のため列自体は残す)
  `ALTER TABLE "SurveyResponse" ALTER COLUMN "wantsMoreLessons" DROP NOT NULL`,
];

function isAuthorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return request.nextUrl.searchParams.get("secret") === secret;
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  for (const sql of CREATE_TABLES_SQL) {
    await prisma.$executeRawUnsafe(sql);
  }

  const { adminEmail } = await runInitialSeed(prisma);

  return NextResponse.json({
    ok: true,
    message: `セットアップが完了しました。管理者アカウント: ${adminEmail}`,
  });
}
