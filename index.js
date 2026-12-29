require("dotenv").config({ override: true });

const express = require("express");
const bcrypt = require("bcrypt");
const { Pool } = require("pg");
const cors = require("cors");

const app = express();
app.use(express.json());
app.use(
  cors({
    origin: ["http://localhost:3000", "http://127.0.0.1:3000"],
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "x-user-role"],
  })
);

const allowedRoles = ["Bursar", "DOS", "DOD", "Student","Parent","Teacher","Admin"];
const allowedStatuses = ["Pending", "Approved", "Rejected", "Active"];

function parseAcademicYear(value) {
  if (typeof value === "number") {
    if (value === 2026 || value === 2027) {
      return "2026-2027";
    }
    return null;
  }

  if (typeof value === "string") {
    const trimmedValue = value.trim();

    if (/^2026-2027$/.test(trimmedValue)) {
      return trimmedValue;
    }

    if (/^2026$/.test(trimmedValue) || /^2027$/.test(trimmedValue)) {
      return "2026-2027";
    }
  }

  return null;
}

function optionalText(value) {
  if (typeof value !== "string") {
    return null;
  }

  const trimmedValue = value.trim();
  return trimmedValue || null;
}

const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_SSL === "false"
        ? false
        : { rejectUnauthorized: false },
    })
  : new Pool({
      host: process.env.DB_HOST || "localhost",
      port: Number(process.env.DB_PORT || 5432),
      database: process.env.DB_NAME || "kiziguro_db",
      user: process.env.DB_USER || "postgres",
      password: process.env.DB_PASSWORD,
    });

async function initializeDatabase() {
  await pool.query(`CREATE SEQUENCE IF NOT EXISTS users_id_seq START WITH 1`);
  await pool.query(`CREATE SEQUENCE IF NOT EXISTS classes_id_seq START WITH 1`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(32) PRIMARY KEY,
      full_name VARCHAR(150) NOT NULL,
      phone_number VARCHAR(30) NOT NULL UNIQUE,
      email VARCHAR(255) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role VARCHAR(50) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'Pending',
      created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    DO $$
    DECLARE
      id_type TEXT;
    BEGIN
      SELECT data_type
      INTO id_type
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'users'
        AND column_name = 'id';

      IF id_type = 'integer' OR id_type = 'bigint' THEN
        ALTER TABLE users RENAME COLUMN id TO numeric_id;

        ALTER TABLE users
          ADD COLUMN id VARCHAR(32);

        WITH ranked AS (
          SELECT numeric_id,
                 'GSKZGR' || LPAD(ROW_NUMBER() OVER (ORDER BY numeric_id)::TEXT, 3, '0') AS generated_id
          FROM users
        )
        UPDATE users
        SET id = ranked.generated_id
        FROM ranked
        WHERE users.numeric_id = ranked.numeric_id;

        ALTER TABLE users ALTER COLUMN id SET NOT NULL;
        ALTER TABLE users DROP CONSTRAINT users_pkey;
        ALTER TABLE users ADD PRIMARY KEY (id);
        ALTER TABLE users DROP COLUMN numeric_id;
      END IF;
    END $$;
  `);

  await pool.query(`
    ALTER TABLE users
      ALTER COLUMN id SET DEFAULT (
        'GSKZGR' || LPAD(nextval('users_id_seq')::TEXT, 3, '0')
      )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS classes (
        id VARCHAR(32) PRIMARY KEY DEFAULT (
          'CLS' || LPAD(nextval('classes_id_seq')::TEXT, 3, '0')
        ),
        class_name VARCHAR(150) NOT NULL UNIQUE,
        school_fees NUMERIC(12, 2) NOT NULL DEFAULT 0,
        created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    ALTER TABLE classes
      ADD COLUMN IF NOT EXISTS school_fees NUMERIC(12, 2) NOT NULL DEFAULT 0
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS students (
      sdms_code VARCHAR(50) PRIMARY KEY,
      full_name VARCHAR(150) NOT NULL,
      email VARCHAR(255) NOT NULL UNIQUE,
      class_id VARCHAR(32) NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      CONSTRAINT students_class_id_fkey
        FOREIGN KEY (class_id)
        REFERENCES classes(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS parent_students (
      parent_id VARCHAR(32) NOT NULL,
      student_id VARCHAR(50) NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      PRIMARY KEY (parent_id, student_id),
      CONSTRAINT parent_students_parent_id_fkey
        FOREIGN KEY (parent_id)
        REFERENCES users(id)
        ON UPDATE CASCADE
        ON DELETE CASCADE,
      CONSTRAINT parent_students_student_id_fkey
        FOREIGN KEY (student_id)
        REFERENCES students(sdms_code)
        ON UPDATE CASCADE
        ON DELETE CASCADE
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS student_payments (
      id BIGSERIAL PRIMARY KEY,
      student_id VARCHAR(50) NOT NULL,
      paid_amount NUMERIC(12, 2) NOT NULL CHECK (paid_amount > 0),
      term VARCHAR(50) NOT NULL,
      academic_year VARCHAR(9) NOT NULL CHECK (academic_year = '2026-2027'),
      ream_paper_status VARCHAR(30),
      school_badge_status VARCHAR(30),
      student_card_status VARCHAR(30),
      discipline_card_status VARCHAR(30),
      toilet_paper_status VARCHAR(30),
      plate_with_fork_status VARCHAR(30),
      payment_details JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      CONSTRAINT student_payments_student_id_fkey
        FOREIGN KEY (student_id)
        REFERENCES students(sdms_code)
        ON UPDATE CASCADE
        ON DELETE RESTRICT
    )
  `);

  await pool.query(`
    ALTER TABLE student_payments
      ADD COLUMN IF NOT EXISTS ream_paper_status VARCHAR(30),
      ADD COLUMN IF NOT EXISTS school_badge_status VARCHAR(30),
      ADD COLUMN IF NOT EXISTS student_card_status VARCHAR(30),
      ADD COLUMN IF NOT EXISTS discipline_card_status VARCHAR(30),
      ADD COLUMN IF NOT EXISTS toilet_paper_status VARCHAR(30),
      ADD COLUMN IF NOT EXISTS plate_with_fork_status VARCHAR(30),
      ADD COLUMN IF NOT EXISTS payment_details JSONB NOT NULL DEFAULT '{}'::jsonb
  `);

  await pool.query(`
    DO $$
    DECLARE
      constraint_record RECORD;
    BEGIN
      FOR constraint_record IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'student_payments'::regclass
          AND conname LIKE '%academic_year%'
      LOOP
        EXECUTE format(
          'ALTER TABLE student_payments DROP CONSTRAINT %I',
          constraint_record.conname
        );
      END LOOP;

      ALTER TABLE student_payments
        ALTER COLUMN academic_year TYPE VARCHAR(9)
        USING CASE
          WHEN academic_year::TEXT = '2026' THEN '2026-2027'
          WHEN academic_year::TEXT = '2027' THEN '2026-2027'
          ELSE academic_year::TEXT
        END;

      ALTER TABLE student_payments
        ADD CONSTRAINT student_payments_academic_year_check
        CHECK (academic_year = '2026-2027');
    END $$
  `);

  await pool.query(`
    SELECT setval(
      'users_id_seq',
      GREATEST(
        COALESCE(
          (
            SELECT MAX(
              NULLIF(REGEXP_REPLACE(id, '^GSKZGR', ''), '')::INTEGER
            )
            FROM users
          ),
          0
        ),
        1
      ),
      true
    )
  `);

  await pool.query(`
    SELECT setval(
      'classes_id_seq',
      GREATEST(
        COALESCE(
          (
            SELECT MAX(
              NULLIF(REGEXP_REPLACE(id, '[^0-9]', '', 'g'), '')::INTEGER
            )
            FROM classes
          ),
          0
        ),
        1
      ),
      true
    )
  `);
}
app.get("/", (request, response) => {
  response.json({ message: "Welcome to the API Develped by NTEZIRYAYO JEAN BAPTITSE" });
});

app.get(["/api/users", "/api/auth/users"], async (request, response) => {
  try {
    const result = await pool.query(`
      SELECT id, full_name, phone_number, email, role, status, created_at
      FROM users
      ORDER BY created_at DESC, id DESC
    `);

    return response.status(200).json({
      count: result.rowCount,
      users: result.rows,
    });
  } catch (error) {
    console.error("Failed to retrieve users:", error);
    return response.status(500).json({ message: "Failed to retrieve users" });
  }
});

app.get("/api/classes", async (request, response) => {
  try {
    const result = await pool.query(`
      SELECT id, class_name, school_fees, created_at
      FROM classes
      ORDER BY created_at DESC, id DESC
    `);

    return response.status(200).json({
      count: result.rowCount,
      classes: result.rows,
    });
  } catch (error) {
    console.error("Failed to retrieve classes:", error);
    return response.status(500).json({ message: "Failed to retrieve classes" });
  }
});

app.get(["/api/fees", "/api/admin/fees", "/api/bursar/fees"], async (request, response) => {
  try {
    const result = await pool.query(`
      SELECT id, class_name, school_fees, created_at
      FROM classes
      ORDER BY created_at DESC, id DESC
    `);

    const fees = result.rows.map((row) => ({
      ...row,
      required_fee: row.school_fees,
    }));

    return response.status(200).json({
      count: result.rowCount,
      fees,
      classes: result.rows,
    });
  } catch (error) {
    console.error("Failed to retrieve fees:", error);
    return response.status(500).json({ message: "Failed to retrieve fees" });
  }
});

app.get([
  "/api/fees/:classId",
  "/api/classes/:classId/required-fee",
], async (request, response) => {
  const classId = request.params.classId?.trim();

  if (!classId) {
    return response.status(400).json({ message: "classId is required" });
  }

  try {
    const result = await pool.query(
      `
      SELECT id, class_name, school_fees, created_at
      FROM classes
      WHERE id = $1
      `,
      [classId]
    );

    if (result.rows.length === 0) {
      return response.status(404).json({ message: "Class fee not found" });
    }

    const fee = {
      ...result.rows[0],
      required_fee: result.rows[0].school_fees,
    };

    return response.status(200).json({
      fee,
      required_fee: fee.required_fee,
      school_fees: fee.school_fees,
    });
  } catch (error) {
    console.error("Failed to retrieve required fee:", error);
    return response.status(500).json({ message: "Failed to retrieve required fee" });
  }
});

app.post(["/api/classes", "/api/class"], async (request, response) => {
  const id = request.body.id?.trim();
  const className = request.body.class_name?.trim();
  const schoolFees = request.body.school_fees ?? request.body.schoolFees ?? 0;

  if (!className) {
    return response.status(400).json({
      message: "class_name is required",
    });
  }

  if (!Number.isFinite(Number(schoolFees)) || Number(schoolFees) < 0) {
    return response.status(400).json({
      message: "school_fees must be a valid non-negative amount",
    });
  }

  try {
    const result = id
      ? await pool.query(
          `
          INSERT INTO classes (id, class_name, school_fees)
          VALUES ($1, $2, $3)
          RETURNING id, class_name, school_fees, created_at
          `,
          [id, className, schoolFees]
        )
      : await pool.query(
          `
          INSERT INTO classes (class_name, school_fees)
          VALUES ($1, $2)
          RETURNING id, class_name, school_fees, created_at
          `,
          [className, schoolFees]
        );

    return response.status(201).json({
      message: "Class created successfully",
      class: result.rows[0],
    });
  } catch (error) {
    if (error.code === "23505") {
      return response.status(409).json({
        message: "A class with this id or class_name already exists",
      });
    }

    console.error("Failed to create class:", error);
    return response.status(500).json({ message: "Failed to create class" });
  }
});

app.put("/api/classes/:id/school-fees", async (request, response) => {
  const { id } = request.params;
  const schoolFees = request.body.school_fees ?? request.body.schoolFees;

  if (schoolFees === undefined || schoolFees === null || schoolFees === "") {
    return response.status(400).json({
      message: "school_fees is required",
    });
  }

  if (!Number.isFinite(Number(schoolFees)) || Number(schoolFees) < 0) {
    return response.status(400).json({
      message: "school_fees must be a valid non-negative amount",
    });
  }

  try {
    const result = await pool.query(
      `
      UPDATE classes
      SET school_fees = $1
      WHERE id = $2
      RETURNING id, class_name, school_fees, created_at
      `,
      [Number(schoolFees), id]
    );

    if (result.rows.length === 0) {
      return response.status(404).json({ message: "Class not found" });
    }

    return response.status(200).json({
      message: "School fees updated successfully",
      class: result.rows[0],
    });
  } catch (error) {
    console.error("Failed to update school fees:", error);
    return response.status(500).json({
      message: "Failed to update school fees",
    });
  }
});

async function updateClass(request, response) {
  const id = request.params.id?.trim();
  const className = request.body.class_name?.trim();
  const schoolFees = request.body.school_fees ?? request.body.schoolFees;

  if (!id) {
    return response.status(400).json({ message: "class id is required" });
  }

  if (request.method === "PUT" && (!className || schoolFees === undefined || schoolFees === null || schoolFees === "")) {
    return response.status(400).json({
      message: "class_name and school_fees are required",
    });
  }

  if (className === undefined && (schoolFees === undefined || schoolFees === null || schoolFees === "")) {
    return response.status(400).json({
      message: "At least one of class_name or school_fees is required",
    });
  }

  if (className !== undefined && !className) {
    return response.status(400).json({ message: "class_name cannot be empty" });
  }

  if (schoolFees !== undefined && schoolFees !== null && schoolFees !== "") {
    if (!Number.isFinite(Number(schoolFees)) || Number(schoolFees) < 0) {
      return response.status(400).json({
        message: "school_fees must be a valid non-negative amount",
      });
    }
  }

  try {
    const existingResult = await pool.query(
      `SELECT id, class_name, school_fees, created_at FROM classes WHERE id = $1`,
      [id]
    );

    if (existingResult.rows.length === 0) {
      return response.status(404).json({ message: "Class not found" });
    }

    const nextClassName = className ?? existingResult.rows[0].class_name;
    const nextSchoolFees =
      schoolFees === undefined || schoolFees === null || schoolFees === ""
        ? existingResult.rows[0].school_fees
        : Number(schoolFees);

    const result = await pool.query(
      `
      UPDATE classes
      SET class_name = $1,
          school_fees = $2
      WHERE id = $3
      RETURNING id, class_name, school_fees, created_at
      `,
      [nextClassName, nextSchoolFees, id]
    );

    return response.status(200).json({
      message: "Class updated successfully",
      class: result.rows[0],
    });
  } catch (error) {
    if (error.code === "23505") {
      return response.status(409).json({
        message: "A class with this class_name already exists",
      });
    }

    console.error("Failed to update class:", error);
    return response.status(500).json({ message: "Failed to update class" });
  }
}

app.put(["/api/classes/:id", "/api/bursar/classes/:id"], updateClass);
app.patch(["/api/classes/:id", "/api/bursar/classes/:id"], updateClass);

app.delete(["/api/classes/:id", "/api/bursar/classes/:id"], async (request, response) => {
  const id = request.params.id?.trim();

  if (!id) {
    return response.status(400).json({ message: "class id is required" });
  }

  try {
    const studentResult = await pool.query(
      `SELECT sdms_code FROM students WHERE class_id = $1 LIMIT 1`,
      [id]
    );

    if (studentResult.rows.length > 0) {
      return response.status(409).json({
        message: "Class cannot be deleted because it has assigned students",
      });
    }

    const result = await pool.query(
      `
      DELETE FROM classes
      WHERE id = $1
      RETURNING id, class_name, school_fees, created_at
      `,
      [id]
    );

    if (result.rows.length === 0) {
      return response.status(404).json({ message: "Class not found" });
    }

    return response.status(200).json({
      message: "Class deleted successfully",
      class: result.rows[0],
    });
  } catch (error) {
    if (error.code === "23503") {
      return response.status(409).json({
        message: "Class cannot be deleted because it is referenced by another record",
      });
    }

    console.error("Failed to delete class:", error);
    return response.status(500).json({ message: "Failed to delete class" });
  }
});

app.get("/api/students", async (request, response) => {
  const classId = (
    request.query.class_id ||
    request.query.classId
  )?.trim();

  try {
    if (classId) {
      const classResult = await pool.query(
        `SELECT id, class_name, school_fees, created_at FROM classes WHERE id = $1`,
        [classId]
      );

      if (classResult.rows.length === 0) {
        return response.status(404).json({ message: "Class not found" });
      }

      const result = await pool.query(
        `
        SELECT
          s.sdms_code,
          s.full_name,
          s.email,
          s.class_id,
          c.class_name,
          c.school_fees,
          s.created_at
        FROM students s
        JOIN classes c ON c.id = s.class_id
        WHERE s.class_id = $1
        ORDER BY s.created_at DESC, s.sdms_code DESC
        `,
        [classId]
      );

      const classData = {
        ...classResult.rows[0],
        required_fee: classResult.rows[0].school_fees,
      };

      return response.status(200).json({
        count: result.rowCount,
        class_id: classId,
        class: classData,
        required_fee: classData.required_fee,
        students: result.rows,
      });
    }

    const result = await pool.query(`
      SELECT
        s.sdms_code,
        s.full_name,
        s.email,
        s.class_id,
        c.class_name,
        c.school_fees,
        s.created_at
      FROM students s
      JOIN classes c ON c.id = s.class_id
      ORDER BY s.created_at DESC, s.sdms_code DESC
    `);

    return response.status(200).json({
      count: result.rowCount,
      students: result.rows,
    });
  } catch (error) {
    console.error("Failed to retrieve students:", error);
    return response.status(500).json({ message: "Failed to retrieve students" });
  }
});

app.get("/api/classes/:classId/students", async (request, response) => {
  const classId = request.params.classId?.trim();

  if (!classId) {
    return response.status(400).json({ message: "classId is required" });
  }

  try {
    const classResult = await pool.query(
      `SELECT id, class_name, school_fees, created_at FROM classes WHERE id = $1`,
      [classId]
    );

    if (classResult.rows.length === 0) {
      return response.status(404).json({ message: "Class not found" });
    }

    const result = await pool.query(
      `
      SELECT
        s.sdms_code,
        s.full_name,
        s.email,
        s.class_id,
        c.class_name,
        c.school_fees,
        s.created_at
      FROM students s
      JOIN classes c ON c.id = s.class_id
      WHERE s.class_id = $1
      ORDER BY s.created_at DESC, s.sdms_code DESC
      `,
      [classId]
    );

    const classData = {
      ...classResult.rows[0],
      required_fee: classResult.rows[0].school_fees,
    };

    return response.status(200).json({
      count: result.rowCount,
      class: classData,
      required_fee: classData.required_fee,
      students: result.rows,
    });
  } catch (error) {
    console.error("Failed to retrieve students by class:", error);
    return response.status(500).json({
      message: "Failed to retrieve students by class",
    });
  }
});

app.post(["/api/students", "/api/student"], async (request, response) => {
  const sdmsCode = (request.body.sdms_code || request.body.sdmsCode)?.trim();
  const fullName = (
    request.body.full_names ||
    request.body.full_name ||
    request.body.fullName
  )?.trim();
  const email = (request.body.email)?.trim().toLowerCase();
  const classId = (request.body.class_id || request.body.classId)?.trim();

  if (!sdmsCode || !fullName || !email || !classId) {
    return response.status(400).json({
      message: "sdms_code, full_names, email, and class_id are required",
    });
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return response.status(400).json({ message: "Invalid email address" });
  }

  try {
    const classResult = await pool.query(
      `SELECT id, class_name FROM classes WHERE id = $1`,
      [classId]
    );

    if (classResult.rows.length === 0) {
      return response.status(404).json({ message: "Class not found" });
    }

    const result = await pool.query(
      `
      INSERT INTO students (sdms_code, full_name, email, class_id)
      VALUES ($1, $2, $3, $4)
      RETURNING sdms_code, full_name, email, class_id, created_at
      `,
      [sdmsCode, fullName, email, classId]
    );

    return response.status(201).json({
      message: "Student created successfully",
      student: {
        ...result.rows[0],
        class_name: classResult.rows[0].class_name,
      },
    });
  } catch (error) {
    if (error.code === "23505") {
      return response.status(409).json({
        message: "A student with this sdms_code or email already exists",
      });
    }

    if (error.code === "23503") {
      return response.status(404).json({ message: "Class not found" });
    }

    console.error("Failed to create student:", error);
    return response.status(500).json({ message: "Failed to create student" });
  }
});

async function updateStudent(request, response) {
  const studentId = request.params.studentId?.trim();
  const sdmsCode = (
    request.body.sdms_code ||
    request.body.sdmsCode ||
    studentId
  )?.trim();
  const fullName = (
    request.body.full_names ||
    request.body.full_name ||
    request.body.fullName
  )?.trim();
  const email = request.body.email?.trim().toLowerCase();
  const classId = (
    request.body.class_id ||
    request.body.classId
  )?.trim();

  if (!studentId) {
    return response.status(400).json({ message: "studentId is required" });
  }

  if (!sdmsCode || !fullName || !email || !classId) {
    return response.status(400).json({
      message: "sdms_code, full_names, email, and class_id are required",
    });
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return response.status(400).json({ message: "Invalid email address" });
  }

  try {
    const classResult = await pool.query(
      "SELECT id, class_name FROM classes WHERE id = $1",
      [classId]
    );

    if (classResult.rows.length === 0) {
      return response.status(404).json({ message: "Class not found" });
    }

    const result = await pool.query(
      `
      UPDATE students
      SET sdms_code = $1,
          full_name = $2,
          email = $3,
          class_id = $4
      WHERE sdms_code = $5
      RETURNING sdms_code, full_name, email, class_id, created_at
      `,
      [sdmsCode, fullName, email, classId, studentId]
    );

    if (result.rows.length === 0) {
      return response.status(404).json({ message: "Student not found" });
    }

    return response.status(200).json({
      message: "Student updated successfully",
      student: {
        ...result.rows[0],
        class_name: classResult.rows[0].class_name,
      },
    });
  } catch (error) {
    if (error.code === "23505") {
      return response.status(409).json({
        message: "A student with this sdms_code or email already exists",
      });
    }

    if (error.code === "23503") {
      return response.status(404).json({ message: "Class not found" });
    }

    console.error("Failed to update student:", error);
    return response.status(500).json({ message: "Failed to update student" });
  }
}

app.put(["/api/students/:studentId", "/api/student/:studentId"], updateStudent);
app.patch(["/api/students/:studentId", "/api/student/:studentId"], updateStudent);

app.delete(["/api/students/:studentId", "/api/student/:studentId"], async (request, response) => {
  const studentId = request.params.studentId?.trim();

  if (!studentId) {
    return response.status(400).json({ message: "studentId is required" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "DELETE FROM student_payments WHERE student_id = $1",
      [studentId]
    );
    const result = await client.query(
      `
      DELETE FROM students
      WHERE sdms_code = $1
      RETURNING sdms_code, full_name, email, class_id
      `,
      [studentId]
    );

    if (result.rows.length === 0) {
      await client.query("ROLLBACK");
      return response.status(404).json({ message: "Student not found" });
    }

    await client.query("COMMIT");
    return response.status(200).json({
      message: "Student deleted successfully",
      student: result.rows[0],
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Failed to delete student:", error);
    return response.status(500).json({ message: "Failed to delete student" });
  } finally {
    client.release();
  }
});

app.post(["/api/parents/students", "/api/parents/:parentId/students"], async (request, response) => {
  const parentId = (
    request.params.parentId ||
    request.body.parent_id ||
    request.body.parentId
  )?.trim();
  const studentId = (
    request.body.student_id ||
    request.body.studentId ||
    request.body.sdms_code ||
    request.body.sdmsCode
  )?.trim();

  if (!parentId || !studentId) {
    return response.status(400).json({
      message: "parentId and student_id are required",
    });
  }

  try {
    const parentResult = await pool.query(
      `SELECT id, full_name, role FROM users WHERE id = $1`,
      [parentId]
    );

    if (parentResult.rows.length === 0) {
      return response.status(404).json({ message: "Parent not found" });
    }

    if (parentResult.rows[0].role !== "Parent") {
      return response.status(400).json({ message: "User is not a parent" });
    }

    const studentResult = await pool.query(
      `
      SELECT s.sdms_code, s.full_name, s.email, s.class_id, c.class_name
      FROM students s
      JOIN classes c ON c.id = s.class_id
      WHERE s.sdms_code = $1
      `,
      [studentId]
    );

    if (studentResult.rows.length === 0) {
      return response.status(404).json({ message: "Student not found" });
    }

    const assignmentResult = await pool.query(
      `
      INSERT INTO parent_students (parent_id, student_id)
      VALUES ($1, $2)
      ON CONFLICT (parent_id, student_id) DO NOTHING
      RETURNING parent_id, student_id, created_at
      `,
      [parentId, studentId]
    );

    const wasAssigned = assignmentResult.rows.length > 0;

    return response.status(wasAssigned ? 201 : 200).json({
      message: wasAssigned
        ? "Student assigned to parent successfully"
        : "Student is already assigned to this parent",
      parent: parentResult.rows[0],
      student: studentResult.rows[0],
    });
  } catch (error) {
    if (error.code === "23503") {
      return response.status(404).json({ message: "Parent or student not found" });
    }

    console.error("Failed to assign student to parent:", error);
    return response.status(500).json({
      message: "Failed to assign student to parent",
    });
  }
});

app.get([
  "/api/parents/:parentId/students",
  "/api/parents/students",
  "/api/students/by-parent/:parentId",
], async (request, response) => {
  const parentId = (
    request.params.parentId ||
    request.query.parent_id ||
    request.query.parentId
  )?.trim();

  if (!parentId) {
    return response.status(400).json({ message: "parentId is required" });
  }

  try {
    const parentResult = await pool.query(
      `SELECT id, full_name, role FROM users WHERE id = $1`,
      [parentId]
    );

    if (parentResult.rows.length === 0) {
      return response.status(404).json({ message: "Parent not found" });
    }

    if (parentResult.rows[0].role !== "Parent") {
      return response.status(400).json({ message: "User is not a parent" });
    }

    const result = await pool.query(
      `
      SELECT s.sdms_code, s.full_name, s.email, s.class_id,
             c.class_name, ps.created_at
      FROM parent_students ps
      JOIN students s ON s.sdms_code = ps.student_id
      JOIN classes c ON c.id = s.class_id
      WHERE ps.parent_id = $1
      ORDER BY ps.created_at DESC, s.full_name ASC
      `,
      [parentId]
    );

    return response.status(200).json({
      count: result.rowCount,
      parent: parentResult.rows[0],
      students: result.rows,
    });
  } catch (error) {
    console.error("Failed to retrieve parent students:", error);
    return response.status(500).json({
      message: "Failed to retrieve parent students",
    });
  }
});

app.post(["/api/payments", "/api/students/:studentId/payments"], async (request, response) => {
  const studentId = (
    request.params.studentId ||
    request.body.student_id ||
    request.body.studentId ||
    request.body.sdms_code ||
    request.body.sdmsCode
  )?.trim();
  const paidAmount = request.body.paid_amount ?? request.body.paidAmount;
  const term = (request.body.term)?.trim();
  const year = request.body.year ?? request.body.academic_year;
  const reamPaperStatus = optionalText(
    request.body.ream_paper_status ??
    request.body.ream_paper ??
    request.body.reamPaper ??
    request.body.reamAndPaper ??
    request.body.ream_and_paper
  );
  const schoolBadgeStatus = optionalText(
    request.body.school_badge_status ??
    request.body.school_badge ??
    request.body.schoolBadge
  );
  const studentCardStatus = optionalText(
    request.body.student_card_status ??
    request.body.student_card ??
    request.body.studentCard
  );
  const disciplineCardStatus = optionalText(
    request.body.discipline_card_status ??
    request.body.discipline_card ??
    request.body.disciplineCard
  );
  const toiletPaperStatus = optionalText(
    request.body.toilet_paper_status ??
    request.body.toilet_paper ??
    request.body.toiletPaper
  );
  const plateWithForkStatus = optionalText(
    request.body.plate_with_fork_status ??
    request.body.plate_with_fork ??
    request.body.plateWithFork ??
    request.body.plate_fork ??
    request.body.plateFork
  );
  const paymentDetails = {
    ream_paper_status: reamPaperStatus,
    school_badge_status: schoolBadgeStatus,
    student_card_status: studentCardStatus,
    discipline_card_status: disciplineCardStatus,
    toilet_paper_status: toiletPaperStatus,
    plate_with_fork_status: plateWithForkStatus,
  };

  if (!studentId || paidAmount === undefined || paidAmount === null || paidAmount === "" || !term || year === undefined || year === null || year === "") {
    return response.status(400).json({
      message: "student_id, paid_amount, term, and year are required",
    });
  }

  const amount = Number(paidAmount);
  const academicYear = parseAcademicYear(year);

  if (!Number.isFinite(amount) || amount <= 0) {
    return response.status(400).json({
      message: "paid_amount must be greater than zero",
    });
  }

  if (academicYear === null) {
    return response.status(400).json({
      message: "year must be a valid academic year in 2026-2027 format",
    });
  }

  try {
    const studentResult = await pool.query(
      `
      SELECT sdms_code, full_name, class_id
      FROM students
      WHERE sdms_code = $1
      `,
      [studentId]
    );

    if (studentResult.rows.length === 0) {
      return response.status(404).json({ message: "Student not found" });
    }

    const result = await pool.query(
      `
      INSERT INTO student_payments (
        student_id,
        paid_amount,
        term,
        academic_year,
        ream_paper_status,
        school_badge_status,
        student_card_status,
        discipline_card_status,
        toilet_paper_status,
        plate_with_fork_status,
        payment_details
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING id, student_id, paid_amount, term, academic_year,
        ream_paper_status, school_badge_status, student_card_status,
        discipline_card_status, toilet_paper_status, plate_with_fork_status,
        payment_details, created_at
      `,
      [
        studentId,
        amount,
        term,
        academicYear,
        reamPaperStatus,
        schoolBadgeStatus,
        studentCardStatus,
        disciplineCardStatus,
        toiletPaperStatus,
        plateWithForkStatus,
        JSON.stringify(paymentDetails),
      ]
    );

    return response.status(201).json({
      message: "Student payment recorded successfully",
      payment: {
        ...result.rows[0],
        student: studentResult.rows[0],
      },
    });
  } catch (error) {
    if (error.code === "23503") {
      return response.status(404).json({ message: "Student not found" });
    }

    console.error("Failed to record student payment:", error);
    return response.status(500).json({
      message: "Failed to record student payment",
    });
  }
});

app.get("/api/students/:studentId/payments", async (request, response) => {
  const studentId = request.params.studentId?.trim();

  if (!studentId) {
    return response.status(400).json({ message: "studentId is required" });
  }

  try {
    const studentResult = await pool.query(
      `
      SELECT
        s.sdms_code,
        s.full_name,
        s.email,
        s.class_id,
        c.class_name
      FROM students s
      JOIN classes c ON c.id = s.class_id
      WHERE s.sdms_code = $1
      `,
      [studentId]
    );

    if (studentResult.rows.length === 0) {
      return response.status(404).json({ message: "Student not found" });
    }

    const result = await pool.query(
      `
      SELECT id, student_id, paid_amount, term, academic_year,
        ream_paper_status, school_badge_status, student_card_status,
        discipline_card_status, toilet_paper_status, plate_with_fork_status,
        payment_details, created_at
      FROM student_payments
      WHERE student_id = $1
      ORDER BY created_at DESC, id DESC
      `,
      [studentId]
    );

    return response.status(200).json({
      count: result.rowCount,
      student: studentResult.rows[0],
      payments: result.rows,
    });
  } catch (error) {
    console.error("Failed to retrieve student payments:", error);
    return response.status(500).json({
      message: "Failed to retrieve student payments",
    });
  }
});

async function updatePayment(request, response) {
  const paymentId = Number(request.params.id);

  if (!Number.isInteger(paymentId) || paymentId <= 0) {
    return response.status(400).json({ message: "payment id must be valid" });
  }

  const paidAmount = request.body.paid_amount ?? request.body.paidAmount;
  const term = request.body.term?.trim();
  const year = request.body.year ?? request.body.academic_year;

  if (paidAmount === undefined || paidAmount === null || paidAmount === "" ||
      !term || year === undefined || year === null || year === "") {
    return response.status(400).json({
      message: "paid_amount, term, and year are required",
    });
  }

  const amount = Number(paidAmount);
  const academicYear = parseAcademicYear(year);

  if (!Number.isFinite(amount) || amount <= 0) {
    return response.status(400).json({
      message: "paid_amount must be greater than zero",
    });
  }

  if (academicYear === null) {
    return response.status(400).json({
      message: "year must be a valid academic year in 2026-2027 format",
    });
  }

  const reamPaperStatus = optionalText(
    request.body.ream_paper_status ?? request.body.ream_paper ?? request.body.reamPaper
  );
  const schoolBadgeStatus = optionalText(
    request.body.school_badge_status ?? request.body.school_badge ?? request.body.schoolBadge
  );
  const studentCardStatus = optionalText(
    request.body.student_card_status ?? request.body.student_card ?? request.body.studentCard
  );
  const disciplineCardStatus = optionalText(
    request.body.discipline_card_status ?? request.body.discipline_card ?? request.body.disciplineCard
  );
  const toiletPaperStatus = optionalText(
    request.body.toilet_paper_status ?? request.body.toilet_paper ?? request.body.toiletPaper
  );
  const plateWithForkStatus = optionalText(
    request.body.plate_with_fork_status ??
    request.body.plate_fork_status ??
    request.body.plate_with_fork ??
    request.body.plateWithFork ??
    request.body.plateFork
  );
  const paymentDetails = {
    ream_paper_status: reamPaperStatus,
    school_badge_status: schoolBadgeStatus,
    student_card_status: studentCardStatus,
    discipline_card_status: disciplineCardStatus,
    toilet_paper_status: toiletPaperStatus,
    plate_with_fork_status: plateWithForkStatus,
  };

  try {
    const result = await pool.query(
      `
      UPDATE student_payments
      SET paid_amount = $1,
          term = $2,
          academic_year = $3,
          ream_paper_status = $4,
          school_badge_status = $5,
          student_card_status = $6,
          discipline_card_status = $7,
          toilet_paper_status = $8,
          plate_with_fork_status = $9,
          payment_details = $10
      WHERE id = $11
      RETURNING id, student_id, paid_amount, term, academic_year,
        ream_paper_status, school_badge_status, student_card_status,
        discipline_card_status, toilet_paper_status, plate_with_fork_status,
        payment_details, created_at
      `,
      [
        amount,
        term,
        academicYear,
        reamPaperStatus,
        schoolBadgeStatus,
        studentCardStatus,
        disciplineCardStatus,
        toiletPaperStatus,
        plateWithForkStatus,
        JSON.stringify(paymentDetails),
        paymentId,
      ]
    );

    if (result.rows.length === 0) {
      return response.status(404).json({ message: "Payment not found" });
    }

    return response.status(200).json({
      message: "Student payment updated successfully",
      payment: result.rows[0],
    });
  } catch (error) {
    console.error("Failed to update student payment:", error);
    return response.status(500).json({
      message: "Failed to update student payment",
    });
  }
}

app.put("/api/payments/:id", updatePayment);
app.patch("/api/payments/:id", updatePayment);

app.put("/api/users/:id/status", async (request, response) => {
  const { id } = request.params;
  const status = request.body.status?.trim();

  if (!status) {
    return response.status(400).json({ message: "status is required" });
  }

  if (!allowedStatuses.includes(status)) {
    return response.status(400).json({
      message: "status must be one of: Pending, Approved, Rejected, Active",
    });
  }

  try {
    const result = await pool.query(
      `
      UPDATE users
      SET status = $1
      WHERE id = $2
      RETURNING id, full_name, phone_number, email, role, status, created_at
      `,
      [status, id]
    );

    if (result.rows.length === 0) {
      return response.status(404).json({ message: "User not found" });
    }

    return response.status(200).json({
      message: "User status updated successfully",
      user: result.rows[0],
    });
  } catch (error) {
    console.error("Failed to update user status:", error);
    return response.status(500).json({ message: "Failed to update user status" });
  }
});

app.put("/api/users/:id/approve", async (request, response) => {
  const { id } = request.params;

  try {
    const result = await pool.query(
      `
      UPDATE users
      SET status = 'Approved'
      WHERE id = $1
      RETURNING id, full_name, phone_number, email, role, status, created_at
      `,
      [id]
    );

    if (result.rows.length === 0) {
      return response.status(404).json({ message: "User not found" });
    }

    return response.status(200).json({
      message: "User approved successfully",
      user: result.rows[0],
    });
  } catch (error) {
    console.error("Failed to approve user:", error);
    return response.status(500).json({ message: "Failed to approve user" });
  }
});

app.put("/api/admin/users/:id", async (request, response) => {
  const userRole = request.get("x-user-role")?.trim();

  if (userRole !== "Admin") {
    return response.status(403).json({
      message: "Only admins can update user roles",
    });
  }

  const id = request.params.id?.trim();
  const role = request.body.role?.trim();

  if (!id) {
    return response.status(400).json({ message: "User id is required" });
  }

  if (!role) {
    return response.status(400).json({ message: "role is required" });
  }

  if (!allowedRoles.includes(role)) {
    return response.status(400).json({
      message: "role must be one of: Bursar, DOS, DOD, Student, Parent, Teacher, Admin",
    });
  }

  try {
    const result = await pool.query(
      `
      UPDATE users
      SET role = $1
      WHERE id = $2
      RETURNING id, full_name, phone_number, email, role, status, created_at
      `,
      [role, id]
    );

    if (result.rows.length === 0) {
      return response.status(404).json({ message: "User not found" });
    }

    return response.status(200).json({
      message: "User role updated successfully",
      user: result.rows[0],
    });
  } catch (error) {
    console.error("Failed to update user role:", error);
    return response.status(500).json({ message: "Failed to update user role" });
  }
});

app.delete(["/api/users/:id", "/api/auth/users/:id", "/api/admin/users/:id"], async (request, response) => {
  const userRole = request.get("x-user-role")?.trim();

  if (userRole !== "Admin") {
    return response.status(403).json({
      message: "Only admins can delete users",
    });
  }

  const id = request.params.id?.trim();

  if (!id) {
    return response.status(400).json({ message: "User id is required" });
  }

  try {
    const result = await pool.query(
      `
      DELETE FROM users
      WHERE id = $1
      RETURNING id, full_name, phone_number, email, role, status, created_at
      `,
      [id]
    );

    if (result.rows.length === 0) {
      return response.status(404).json({ message: "User not found" });
    }

    return response.status(200).json({
      message: "User deleted successfully",
      user: result.rows[0],
    });
  } catch (error) {
    if (error.code === "23503") {
      return response.status(409).json({
        message: "User cannot be deleted because it is referenced by another record",
      });
    }

    console.error("Failed to delete user:", error);
    return response.status(500).json({ message: "Failed to delete user" });
  }
});

app.post("/api/auth/login", async (request, response) => {
  const username = request.body.username?.trim();
  const password = request.body.password;

  if (!username || !password) {
    return response.status(400).json({
      message: "username and password are required",
    });
  }

  try {
    const result = await pool.query(
      `
      SELECT id, full_name, phone_number, email, password_hash, role, status
      FROM users
      WHERE email = $1 OR phone_number = $1
      LIMIT 1
      `,
      [username.toLowerCase()]
    );

    if (result.rows.length === 0) {
      return response.status(401).json({ message: "Invalid username or password" });
    }

    const user = result.rows[0];
    const passwordMatches = await bcrypt.compare(password, user.password_hash);

    if (!passwordMatches) {
      return response.status(401).json({ message: "Invalid username or password" });
    }

    if (
      user.role !== "Parent" &&
      user.status !== "Approved" &&
      user.status !== "Active"
    ) {
      return response.status(403).json({
        message: "Account is waiting for approval",
        status: user.status,
      });
    }

    return response.status(200).json({
      message: "Login successful",
      fullName: user.full_name,
      role: user.role,
      user: {
        id: user.id,
        full_name: user.full_name,
        phone_number: user.phone_number,
        email: user.email,
        role: user.role,
        status: user.status,
      },
    });
  } catch (error) {
    console.error("Login failed:", error);
    return response.status(500).json({ message: "Failed to login" });
  }
});

app.post("/api/auth/signup", async (request, response) => {
  const fullName = request.body.fullName?.trim();
  const phoneNumber = request.body.phoneNumber?.trim();
  const email = request.body.email?.trim().toLowerCase();
  const password = request.body.password;
  const role = request.body.role?.trim();

  if (!fullName || !phoneNumber || !email || !password || !role) {
    return response.status(400).json({
      message: "fullName, phoneNumber, email, password, and role are required",
    });
  }

  if (!allowedRoles.includes(role)) {
    return response.status(400).json({
      message: "Role must be one of: Bursar, DOS, DOD, Student, Parent, Teacher, Admin",
    });
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return response.status(400).json({ message: "Invalid email address" });
  }

  if (password.length < 8) {
    return response.status(400).json({
      message: "Password must be at least 8 characters",
    });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const result = await pool.query(
      `
      INSERT INTO users
        (full_name, phone_number, email, password_hash, role, status)
      VALUES ($1, $2, $3, $4, $5, 'Pending')
      RETURNING id, full_name, phone_number, email, role, status, created_at
      `,
      [fullName, phoneNumber, email, passwordHash, role]
    );

    return response.status(201).json({
      message: "User registered successfully",
      user: result.rows[0],
    });
  } catch (error) {
    if (error.code === "23505") {
      return response.status(409).json({
        message: "A user with this email or phone number already exists",
      });
    }

    console.error("Signup failed:", error);
    return response.status(500).json({ message: "Failed to register user" });
  }
});

const port = Number(process.env.PORT || 5000);

initializeDatabase()
  .then(() => {
    app.listen(port, () => {
      console.log(`Server listening on port ${port}`);
    });
  })
  .catch((error) => {
    console.error("Database initialization failed:", error);
    process.exit(1);
  });
