import { render } from '@testing-library/react';
import Avatar from '@/components/Avatar';

const shown = (src: string) => render(<Avatar src={src} />).container.querySelector('img')?.getAttribute('src');

describe('Avatar', () => {
  it('loads a Pocket ID picture from the app itself', () => {
    expect(shown('https://id.example.test/api/users/d6b2a23a-f7dd-4cef-873d-965a6b82e047/profile-picture.png')).toBe(
      '/api/avatar/d6b2a23a-f7dd-4cef-873d-965a6b82e047',
    );
  });

  it('leaves other pictures where they are', () => {
    expect(shown('https://pictures.example.test/me.png')).toBe('https://pictures.example.test/me.png');
  });
});
