export interface Segment { id: string; text: string; location: string }
export interface InterviewDocument { id: string; name: string; type: string; text: string; segments: Segment[]; included: boolean; createdAt: number }
export interface Source { documentId: string; name: string; segmentId: string; excerpt: string; location: string }
export interface CandidateProfile { summary: string; facts: { text: string; source: Source }[] }
