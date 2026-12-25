# Dəstə

A web app for friend groups: posts, turn-based games, making your own games, and finding a missing person for tonight. The screens are in Azerbaijani. There are no bots.

## Try it on a computer

You need [Node.js](https://nodejs.org) 20 or newer.

```
npm install
npm run dev
```

Open http://localhost:3000 and enter the start code `BASLA`. To be a second person, open the invite link in a private window. Data is kept in the `.localdb` folder. The results page is http://localhost:3000/admin with the key `local-admin-key`.

## Put it online

1. **Code:** make a private GitHub repository and upload everything in this folder except `node_modules` and `.localdb`.
2. **Database:** make a project at [Neon](https://neon.com) in a European region. Copy its connection string, which starts with `postgres`.
3. **App:** at [Render](https://render.com), choose New, then Blueprint, and pick the repository. Fill in:
   - `DATABASE_URL`: the string from step 2
   - `START_CODE`: a code you make up. Anyone who has it can sign up and create a group, so don't post it publicly.
   - `CONTACT`: `mailto:` followed by your email. Alert services use it to reach you if something goes wrong.
4. **First group:** open the address Render gives you, enter your start code and create a group. Invite friends with **Dəvət göndər**.
5. **Results:** open `/admin` on the same address. Copy the `ADMIN_KEY` that Render made from the Environment page.

The database tables are created the first time the app starts.

**Before inviting real groups, move the app to a paid Render plan.** The free plan sleeps after 15 minutes without visitors. While it sleeps, finished games are not closed and their alerts are late, and the next visitor waits about a minute.

## Alerts

- **Android and computers:** Mən, then Qoş.
- **iPhone:** the app must be on the Home Screen first. **Mən** shows the steps. The Home Screen copy may ask people to sign in again, which is what the login code (*giriş kodu*) is for.
- Alerts are sent for new games, results, new plans, replies to you, and changes to plans you joined. Ordinary posts send none.

## Check before inviting people outside your own circle

- [ ] A lawyer has read the data notice (`RULE` in `public/app.js`) and confirmed what Azerbaijani law requires, including for data stored abroad.
- [ ] The notice names who runs the app and how to contact them.
- [ ] Someone reads the reports on `/admin` every day.
- [ ] Alerts have been tested on one real iPhone and one Android phone.
- [ ] You know how to restore the database from a Neon backup.

The 18+ box is only a statement by the person. The app does not check age or identity.

## Rules you may want to change

| Rule | Now | Where |
|---|---|---|
| Game stays open | 24 hours, or until everyone has played | `ROUND_HOURS` in `app.js` |
| Players needed for a result | 2 | `MIN_PLAYERS` |
| Plan opens to friends of friends | after 30 minutes | `FOF_AFTER_MIN` |
| Largest group | 20 people | `MAX_MEMBERS` |
| Ready-made games | 7 | `games.js` |

Changing the questions of a ready-made game that is already online needs a new `slug`, so old results stay correct.

## Tests

`npm test` runs the access and game rules with several people at once. Set `TEST_DATABASE_URL` to an empty Postgres database to run them there.

## Files

`server.js` starts everything. `app.js` has the rules and the API, `db.js` the tables, `push.js` alerts, `stats.js` the results page numbers, `public/` the screens.
