# job-hunt

Finds jobs that fit you, tailors your resume, and applies, one job at a time. It runs on your own computer.

If you need visa sponsorship, it can also check every company against the official US H-1B filings and estimate the wage level of a job's pay.

## What it does

1. **Scans** company job boards on Greenhouse, Ashby, Lever and Workday, plus Amazon, Google and Netflix.
2. **Filters** by title, place, pay, age, experience, skills and sponsorship.
3. **Tailors** your resume by choosing and ordering your own lines. It never writes new claims.
4. **Applies.** It fills in the form, checks it, submits once, and waits for the confirmation.
5. **Asks you** when it is not sure of an answer, and remembers what you said.

| Site | How it applies |
|---|---|
| Greenhouse, Ashby, Lever | By itself |
| Workday | You sign in, then it fills in each page and submits |
| Amazon, Google, Netflix, iCIMS, others | You sign in, move between pages and submit. It fills in each page |

## Set up

You need [Node.js](https://nodejs.org) 22.18 or newer and Google Chrome.

```bash
git clone https://github.com/Sanket-Rathod/job-hunt.git
cd job-hunt
npm install
npm start init
```

Then fill in the three files in `private/`:

- `profile.yml`: your details, what you are looking for, and your work permission answers. **Check these carefully**, because they are sent to employers.
- `resume.md`: your resume, in the layout shown.
- `sources.yml`: the companies to check.

## Use

```bash
npm start scan                   # find jobs
npm start list                   # see them
npm start run -- --practice      # fill in forms without sending anything
npm start run                    # apply
npm start status                 # see results
```

**`npm start run` sends real applications without asking first.** Do a practice run before it. Set `submit: false` in `profile.yml` to turn sending off completely.

| Command | What it does |
|---|---|
| `npm start signin` | Apply on sites where you sign in |
| `npm start questions` | Answer questions saved while you were away |
| `npm start add <url>` | Add one job from any site |
| `npm start skip <number>` | Remove a job from the list |
| `npm start schedule 10:00` | Scan and apply every day (`schedule off` stops it) |

## H-1B sponsors

```bash
npm start sponsors               # downloads about 350 MB from dol.gov
npm start sponsor credit acceptance
```

This builds a local database from the last four quarters of Labor Condition Applications published by the [US Department of Labor](https://www.dol.gov/agencies/eta/foreign-labor/performance). Set `sponsors: required: true` in `profile.yml` to use it. You can skip very large sponsors and staffing firms, and hide jobs with a low likely wage level.

What to know about it:

- Past filings show that a company has sponsored people. They do not promise it will sponsor you.
- The wage level is an **estimate**. It compares the middle of the posted pay range with the software developer wage for that county. The employer decides the real job code, place and pay.
- Companies are matched by name, so a few may be missed or mismatched.
- This is not legal advice. Ask an immigration lawyer about your own case.

## Safety

- Everything personal stays in `private/` and `data/`, which Git ignores.
- It never reads, types or saves passwords.
- It does not hide that it is automated, and it does not get around human checks. If a site shows one, or emails you a code, it stops or asks you.
- Jobs go one at a time, with a pause between them and a daily limit.
- If it cannot confirm that an application arrived, it marks it for you to check and never sends it again.
- If you set `why_questions: draft`, your resume and the job posting are sent to Claude to write "why this company" answers.

Some sites do not allow automated applications. Check their terms. You are responsible for what is sent in your name.

## Credits

The job board list comes from the [career-ops](https://github.com/career-ops-hq/career-ops) employer registry (CC BY 4.0). See `registry/`. This project is separate from career-ops and is not endorsed by it.

MIT License.
