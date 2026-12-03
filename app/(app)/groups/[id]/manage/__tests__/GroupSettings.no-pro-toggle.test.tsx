import React from 'react'
import { render, screen } from '@testing-library/react'
import GroupSettings from '../components/GroupSettings'

jest.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} />,
}))

const noop = () => {}
const roleNames = {
  admin: { zh: '管理员', en: 'Admin' },
  member: { zh: '成员', en: 'Member' },
}

function renderSettings(premium: boolean) {
  return render(
    <GroupSettings
      group={{ id: 'g1', name: 'Existing group', is_premium_only: premium }}
      editMode
      setEditMode={noop}
      editName="Existing group"
      setEditName={noop}
      editNameEn=""
      setEditNameEn={noop}
      editDescription=""
      setEditDescription={noop}
      editDescriptionEn=""
      setEditDescriptionEn={noop}
      editRules={[]}
      setEditRules={noop}
      newRuleZh=""
      setNewRuleZh={noop}
      newRuleEn=""
      setNewRuleEn={noop}
      editAvatarUrl=""
      setEditAvatarUrl={noop}
      editRoleNames={roleNames}
      setEditRoleNames={noop}
      langTab="zh"
      setLangTab={noop}
      showMultiLang={false}
      setShowMultiLang={noop}
      submitting={false}
      onSubmitEdit={noop}
      onCancelEdit={noop}
      inputStyle={{}}
      labelStyle={{}}
      langTabStyle={() => ({})}
      t={(key) => key}
    />
  )
}

describe('GroupSettings edit form (#870)', () => {
  it.each([true, false])(
    'offers no Pro-only control or upsell while editing (stored flag %p)',
    (premium) => {
      renderSettings(premium)

      // The form itself is in edit mode.
      expect(screen.getByRole('button', { name: 'submitChanges' })).toBeInTheDocument()
      expect(screen.getByText('roleNamesSettings')).toBeInTheDocument()

      expect(screen.queryByText('proExclusiveGroup')).not.toBeInTheDocument()
      expect(screen.queryByText('proExclusiveGroupDesc')).not.toBeInTheDocument()
      expect(screen.queryByText('Pro')).not.toBeInTheDocument()
      expect(screen.queryByRole('link', { name: /pricing|upgrade/i })).not.toBeInTheDocument()
    }
  )
})
