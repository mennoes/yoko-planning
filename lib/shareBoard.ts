// Only the public URL and heading change. Signing, comments and stored
// groups continue to use the original board ID, including on old links.
export function sharePath(boardId: string) {
  return '/share/' + encodeURIComponent(boardId === 'dienjaar' ? 'itorium' : boardId)
}

export function shareBoardId(slug: string) {
  return slug === 'itorium' ? 'dienjaar' : slug
}

export function shareBoardTitle(boardId: string) {
  return boardId === 'dienjaar' ? 'Itorium' : boardId
}
