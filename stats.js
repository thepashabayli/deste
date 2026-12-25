// Pilot results, counted the same way as in the bot simulation so the two can be compared.
export async function stats(q) {
  const one = async s => (await q(s))[0], DAY = `(now() at time zone 'Asia/Baku')::date`;
  const people = await one(`select count(*)::int n from users where deleted_at is null`);
  const kept = await one(`select count(*)::int n, count(*) filter (where v >= 3)::int k from (select u.id, (select count(*) from visits x where x.user_id = u.id and x.day > ${DAY} - 7) v from users u where u.deleted_at is null and u.created_at < now() - interval '7 days') t`);
  const rounds = await one(`select count(*) filter (where status = 'done')::int k, count(*) filter (where status <> 'open')::int n from rounds`);
  const own = await q(`select (a.author_id is not null) own, count(*) filter (where r.status = 'done')::int k, count(*)::int n, coalesce(sum((select count(*) from comments c join posts p on p.id = c.post_id where p.kind = 'result' and p.ref = r.id)),0)::int talk from rounds r join games a on a.id = r.game_id where r.status <> 'open' group by 1`);
  const plans = await q(`select least(need, 3) need, count(*)::int n, count(*) filter (where t >= need)::int k from (select p.need, (select count(*) from plan_people x where x.plan_id = p.id and x.status = 'in') t from plans p where p.status = 'open' and p.starts_at < now()) s group by 1 order by 1`);
  const came = await q(`select outside, count(*)::int n, count(*) filter (where came)::int k from plan_people where came is not null group by 1`);
  const groups = await q(`select row_number() over (order by g.created_at)::int no, (select count(*)::int from members m where m.group_id = g.id) size, (select count(distinct started_by)::int from rounds r where r.group_id = g.id) starters,
    (select count(*)::int from rounds r where r.group_id = g.id and r.status = 'done') games, (select count(*)::int from posts p where p.group_id = g.id and p.kind = 'post') posts, (select count(*)::int from comments c join posts p on p.id = c.post_id where p.group_id = g.id) replies,
    (select count(distinct v.user_id)::int from visits v join members m on m.user_id = v.user_id where m.group_id = g.id and v.day > ${DAY} - 7) active from groups g order by 1`);
  const daily = await q(`select to_char(day, 'YYYY-MM-DD') as day, count(*)::int n from visits where day > ${DAY} - 30 group by day order by day`);
  const reports = await q(`select r.created_at, r.what, r.reason, a.name about, b.name by_name from reports r left join users a on a.id = r.about_id left join users b on b.id = r.by_id order by r.created_at desc limit 50`);
  return { people: people.n, kept, rounds, own, plans, came, groups, daily, reports };
}
