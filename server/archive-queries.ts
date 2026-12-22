import { ARCHIVE_CONSENT, type ArchiveFilter } from '../shared/interview-archive';

const sharedMeeting = `m.kind='meeting' AND json_extract(m.body,'$.archiveConsent')='${ARCHIVE_CONSENT}'`;
export const archiveListSql = `
  WITH interviews AS (
    SELECT m.id, json_extract(m.body,'$.createdAt') AS createdAt,
      json_extract(m.body,'$.setup.participantName') AS participant, json_extract(m.body,'$.setup.target.role') AS role,
      json_extract(m.body,'$.setup.interviewType') AS interviewType, json_extract(m.body,'$.state') AS state,
      json_extract(r.body,'$.status') AS evaluation
    FROM records m LEFT JOIN records r ON r.kind='judge_report' AND r.id=m.id AND r.owner=m.owner
    WHERE ${sharedMeeting}
  )
  SELECT * FROM interviews WHERE (createdAt,id) < (?,?) AND
    (?='' OR instr(lower(participant),lower(?))>0 OR instr(lower(role),lower(?))>0)
  ORDER BY createdAt DESC,id DESC LIMIT 26`;
export const archiveArgs = (f: ArchiveFilter) => [f.before, f.cursor, f.search, f.search, f.search];
export const archiveOwnerSql = `SELECT owner FROM records m WHERE ${sharedMeeting} AND m.id=?`;
export const meetingRecordsSql = "SELECT body FROM records WHERE kind=? AND owner=? AND json_extract(body,'$.meetingId')=?";
