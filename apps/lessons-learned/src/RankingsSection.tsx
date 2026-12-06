import { useState } from 'react';
import { TrophyIcon } from '../../shared-ui/src/Icons';
import type { RankedContributor, RankedLesson, RankingsResponse } from './api';

export type RankingMode = 'lessons' | 'contributors';

type RankingsSectionProps = {
  data?: RankingsResponse;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  onOpenLesson: (lessonId: number) => void;
  onOpenContributor: (userId: string) => void;
};

function orderByPosition<T extends { position: number }>(items: T[]): T[] {
  return [...items].sort((left, right) => left.position - right.position).slice(0, 3);
}

function getPositionLabel(position: number): string {
  if (position === 1) return '1st place';
  if (position === 2) return '2nd place';
  return '3rd place';
}

export function RankingsSection({
  data,
  isLoading,
  isError,
  onRetry,
  onOpenLesson,
  onOpenContributor,
}: RankingsSectionProps) {
  const [mode, setMode] = useState<RankingMode>('lessons');

  const rankedLessons: RankedLesson[] = orderByPosition(data?.mostVotedLessons ?? []);
  const rankedContributors: RankedContributor[] = orderByPosition(data?.topContributors ?? []);

  return (
    <section className="rankings-section" aria-labelledby="rankings-heading">
      <div className="rankings-header">
        <div>
          <h2 id="rankings-heading" className="rankings-title">
            <TrophyIcon size={18} />
            <span>Rankings</span>
          </h2>
          <p className="rankings-subtitle">
            {mode === 'lessons'
              ? 'Top 3 most voted published lessons.'
              : 'Top 3 authorized contributors by published lessons.'}
          </p>
        </div>
        <div className="rankings-mode-toggle segmented-toggle" role="group" aria-label="Ranking mode">
          <button
            type="button"
            className={mode === 'lessons' ? 'rankings-mode-button is-active' : 'rankings-mode-button'}
            aria-pressed={mode === 'lessons'}
            onClick={() => setMode('lessons')}
          >
            Most voted lessons
          </button>
          <button
            type="button"
            className={mode === 'contributors' ? 'rankings-mode-button is-active' : 'rankings-mode-button'}
            aria-pressed={mode === 'contributors'}
            onClick={() => setMode('contributors')}
          >
            Top contributors
          </button>
        </div>
      </div>

      {isLoading && <p role="status">Loading rankings…</p>}

      {!isLoading && isError && (
        <div className="draft-error" role="alert">
          <p>Rankings could not be loaded.</p>
          <button className="draft-cancel" type="button" onClick={onRetry}>Retry</button>
        </div>
      )}

      {!isLoading && !isError && mode === 'lessons' && (
        rankedLessons.length === 0 ? (
          <p className="draft-empty">No lessons have received votes yet.</p>
        ) : (
          <ol className="rankings-list" aria-label="Most voted lessons">
            {rankedLessons.map((lesson) => (
              <li
                key={lesson.id}
                className="rankings-item"
                data-rank={lesson.position}
              >
                <span className="rankings-item__rank" aria-label={getPositionLabel(lesson.position)}>{lesson.position}</span>
                <div className="rankings-item__main">
                  <button
                    type="button"
                    className="rankings-item__title"
                    onClick={() => onOpenLesson(lesson.id)}
                  >
                    {lesson.title}
                  </button>
                  <p className="rankings-item__meta">
                    By {lesson.authorName}
                    {lesson.projectName ? ` · ${lesson.projectName}` : ''}
                  </p>
                </div>
                <dl className="rankings-item__stats">
                  <div>
                    <dt>Votes</dt>
                    <dd>{lesson.votesCount}</dd>
                  </div>
                  <div>
                    <dt>Views</dt>
                    <dd>{lesson.viewCount}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ol>
        )
      )}

      {!isLoading && !isError && mode === 'contributors' && (
        rankedContributors.length === 0 ? (
          <p className="draft-empty">No contributors have published lessons yet.</p>
        ) : (
          <ol className="rankings-list" aria-label="Top contributors">
            {rankedContributors.map((contributor) => (
              <li
                key={contributor.id}
                className="rankings-item"
                data-rank={contributor.position}
              >
                <span className="rankings-item__rank" aria-label={getPositionLabel(contributor.position)}>{contributor.position}</span>
                <div className="rankings-item__main">
                  <span className="profile-avatar" aria-hidden="true">{contributor.initials}</span>
                  <button
                    type="button"
                    className="rankings-item__title"
                    onClick={() => onOpenContributor(contributor.id)}
                  >
                    {contributor.displayName}
                  </button>
                </div>
                <dl className="rankings-item__stats">
                  <div>
                    <dt>Published</dt>
                    <dd>{contributor.publishedLessonsCount}</dd>
                  </div>
                  <div>
                    <dt>Votes</dt>
                    <dd>{contributor.votesReceivedCount}</dd>
                  </div>
                  <div>
                    <dt>Views</dt>
                    <dd>{contributor.viewsReceivedCount}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ol>
        )
      )}
    </section>
  );
}
