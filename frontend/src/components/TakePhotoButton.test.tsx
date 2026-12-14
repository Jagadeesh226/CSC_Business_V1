import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TakePhotoButton } from './TakePhotoButton'
import { ReasonDialog } from './ReasonDialog'

describe('TakePhotoButton', () => {
  it('opens a camera file input (rear camera, images only) and hands over the photo', async () => {
    const onFile = vi.fn()
    const { container } = render(<TakePhotoButton onFile={onFile} label="Take photo of Test document" />)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    expect(input.getAttribute('capture')).toBe('environment')
    expect(input.getAttribute('accept')).toBe('image/jpeg,image/png')
    expect(input.hidden).toBe(true)
    const click = vi.spyOn(input, 'click')
    await userEvent.click(screen.getByRole('button', { name: 'Take photo of Test document' }))
    expect(click).toHaveBeenCalled()
    const photo = new File(['x'], 'photo.jpg', { type: 'image/jpeg' })
    fireEvent.change(input, { target: { files: [photo] } })
    expect(onFile).toHaveBeenCalledWith(photo)
  })

  it('can be disabled while an upload is running', () => {
    render(<TakePhotoButton onFile={() => {}} disabled />)
    expect((screen.getByRole('button', { name: 'Take photo' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('Replace file: a new photo from the camera', () => {
  it('uses the photo as the new file and says so', async () => {
    const onSubmit = vi.fn()
    render(
      <ReasonDialog
        title="Replace file"
        intro="The old file is kept in the history."
        reasonLabel="Why are you replacing it?"
        submitLabel="Replace"
        pendingLabel="Replacing..."
        withFile
        pending={false}
        error={null}
        onSubmit={onSubmit}
        onClose={() => {}}
      />,
    )
    const camera = document.querySelector('input[capture]') as HTMLInputElement
    const photo = new File(['x'], 'photo.jpg', { type: 'image/jpeg' })
    fireEvent.change(camera, { target: { files: [photo] } })
    expect(screen.getByRole('status').textContent).toBe('Photo taken: photo.jpg')
    await userEvent.type(screen.getByLabelText('Why are you replacing it?'), 'Blurred scan')
    await userEvent.click(screen.getByRole('button', { name: 'Replace' }))
    expect(onSubmit).toHaveBeenCalledWith('Blurred scan', photo)
  })
})
