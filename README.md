# Pulpal

Web app for the expert review of LLM-generated endodontic case-based MCQs.

## Reviewers and question sets

Three reviewers (A, B, C). Each one sees the two question sets they belong to,
so every question is rated by exactly two reviewers. A2 and B2 are extra logins with
exactly A's (or B's) questions and order; their reviews are saved separately.

| Reviewer | Question sets            | Questions |
|----------|--------------------------|-----------|
| A        | `pair_AB` + `pair_AC`    | 60        |
| B        | `pair_AB` + `pair_BC`    | 60        |
| C        | `pair_AC` + `pair_BC`    | 60        |
| A2       | same as A (copy)         | 60        |
| B2       | same as B (copy)         | 60        |

The question sets are in `question_sets/`. Each reviewer gets their 60 questions
in a fixed mixed order (same order every time, different per reviewer), so the
arms are not shown in blocks. Arm, approach and target diagnosis are never sent
to the browser. Answer options are shown in the order stored in the file.

A reviewer can stop at any time; after signing in again they continue from the
first question they have not rated.

## Radiographs

Put the radiograph files named in each question's `radiograph.image_file`
(for example `119.JPG`, `65.bmp`) in the `radiographs/` folder. The admin page
lists any that are still missing; those questions show "Radiograph not available".

## Settings (environment variables on Render)

| Variable            | Purpose                                  |
|---------------------|------------------------------------------|
| `REVIEWER_A_CODE`   | access code for reviewer A               |
| `REVIEWER_B_CODE`   | access code for reviewer B               |
| `REVIEWER_C_CODE`   | access code for reviewer C               |
| `REVIEWER_A2_CODE`  | access code for A2 (copy of A)           |
| `REVIEWER_B2_CODE`  | access code for B2 (copy of B)           |
| `REVIEWER_A_NAME`…  | optional name shown after sign-in        |
| `ADMIN_CODE`        | code for the admin page at `/admin`      |
| `SECRET_KEY`        | optional; signs sign-in sessions         |
| `DATABASE_URL`      | PostgreSQL connection (SQLite if unset)  |

Never put the codes in the repository.

## Results

Open `/admin` to see each reviewer's progress and download all reviews as CSV
or JSON. Each row has the reviewer, pair, arm, question id, the radiograph file
and whether it was shown.
