# job-hunt

Finds jobs that fit you, tailors your resume, and applies, one job at a time. It runs on your own computer.

**[See the site and try the demo](https://sanket-rathod.github.io/job-hunt/)**

If you need visa sponsorship, it can also check every company against the official US H-1B filings and estimate the wage level of a job's pay.

## What it does

1. **Scans** company job boards on Greenhouse, Ashby, Lever, Workday, Workable, Rippling and Recruitee, plus Amazon, Google and Netflix.
2. **Filters** by title, place, pay, age, experience, skills and sponsorship.
3. **Tailors** your resume by choosing and ordering your own lines. It never writes new claims.
4. **Applies.** It fills in the form, checks it, submits once, and waits for the confirmation.
   With "Check before sending" on, it waits in the Review tab until you have read every answer and pressed Submit.
5. **Asks you** when it is not sure of an answer, and remembers what you said.

| Site | How it applies |
|---|---|
| Greenhouse, Ashby, Lever, Workable | By itself |
| Workday | By itself, after you save one password in Settings (Mac). Otherwise you sign in and it does the rest |
| Google, Rippling, Recruitee | Opens in your own browser next to the tailored resume. You apply, then press "I sent it" |
| Amazon, Netflix, iCIMS, others | You sign in, move between pages and submit. It fills in each page |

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

Optional: save your Word resume as `private/resume.docx`. Each job then gets a one-page PDF with the same design and the most relevant points. Skill lines change with the job too, using only skills you list. List more of your real work in the page's Settings, and the best points are swapped in.

## Use

```bash
npm start app     # Mac: puts a Job Hunt icon on the Desktop
npm start         # any computer: opens the same page
```

The page runs only on your computer. From there you can find jobs, apply, answer questions, type emailed codes, sign in, and set the times it runs each day.

**"Find jobs and fill them in", "Apply to all" and the automatic runs send real applications, unless `review_before_submit: true` keeps them under Review until you press Submit.** Set `submit: false` in `profile.yml` to turn sending off, or try `npm start run -- --practice` first.

- `To Apply/` has a folder for each waiting job, with its finished resume and the job details.
- `Applied/` has the folders of jobs that were sent.
- Salary questions are answered from the posted range. Without one, a little above the middle of that company's own H-1B filings is used, or the area's usual software pay, if you built the sponsor database.

`npm start help` lists all commands.

### Jobs you applied to yourself

Optional, and off unless you set `check_email: true` in `profile.yml`. It needs [Claude Code](https://claude.com/claude-code), signed in, with Gmail connected at [claude.ai/customize/connectors](https://claude.ai/customize/connectors).

```bash
npm start email -- --preview   # shows what it would change
npm start email                # marks those jobs as applied
```

Automatic runs do the same before they apply, and go on without it if email cannot be read. A job is marked only when a confirmation from the last 30 days names its job number, or the same company and exact title. Anything less certain is listed under `npm start status` for you to check. It never adds a job or sends anything.

## Disk space

Automatic runs also clean up. `npm start cleanup -- --preview` shows what would go.

- Pictures of filled forms: 30 days after sending.
- Tailored resumes: 30 days after sending if the company declined, otherwise after 180 days, so you still have the one you sent when an interview comes.
- Browser cache, when it passes 100 MB. Sign-ins stay.
- Sponsor files older than the last four quarters.

The history of every application and its answers is always kept. Folders holding a file of your own are left alone.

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

- Everything personal stays in `private/`, `data/`, `To Apply/` and `Applied/`, which Git ignores.
- It never reads, types or saves passwords.
- It does not hide that it is automated, and it does not get around human checks. If a site shows one, or emails you a code, it stops or asks you.
- Jobs go one at a time, with a pause between them. You can set a daily limit.
- If it cannot confirm that an application arrived, it marks it for you to check and never sends it again.
- If you set `check_email: true`, the names of companies with open jobs are used to search your Gmail through Claude, and Claude reads the matching emails. It is allowed to search and read only, never to send, label or delete. Only the date, the Gmail message number and the matching job are saved, in `data/`. Email text is not saved by this project.
- If you set `why_questions: draft`, your resume and the job posting are sent to Claude to write "why this company" answers.

Some sites do not allow automated applications. Check their terms. You are responsible for what is sent in your name.

## Credits

The job board list comes from the [career-ops](https://github.com/career-ops-hq/career-ops) employer registry (CC BY 4.0). See `registry/`. This project is separate from career-ops and is not endorsed by it.

MIT License.
