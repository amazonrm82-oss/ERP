import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { BackIcon } from "@/components/ui/icons";
import { TextLink } from "@/components/ui/text-link";
import {
  AddTeamMemberForm,
  DeleteTeamButton,
  RenameTeamForm,
  TeamMembersList,
  TeamParentForm,
} from "@/features/settings/components/team-forms";
import { isAdminRole } from "@/features/settings/permissions";
import { getTeam, listMembers, listTeams } from "@/features/settings/queries";
import { parentChoices, treeIndent } from "@/features/settings/team-tree";
import { getOrgContext } from "@/features/shell/queries";
import { isUuid, paths } from "@/lib/paths";

export const metadata: Metadata = { title: "צוות" };

type Props = { params: Promise<{ orgId: string; teamId: string }> };

export default async function TeamSettingsPage({ params }: Props) {
  const { orgId, teamId } = await params;
  const { role, canWrite } = await getOrgContext(orgId);
  if (!isUuid(teamId)) {
    notFound();
  }
  const [team, members, teams] = await Promise.all([getTeam(orgId, teamId), listMembers(orgId), listTeams(orgId)]);
  if (!team) {
    notFound();
  }
  const editable = isAdminRole(role) && canWrite;
  const inTeam = new Set(team.members.map((member) => member.userId));
  const candidates = members
    .filter((member) => member.status === "active" && !inTeam.has(member.userId))
    .map((member) => ({ userId: member.userId, name: member.name }));
  // PRM-05: where the team sits in the tree, the teams it may move under and the teams below it
  const place = teams.find((t) => t.id === team.id);
  const parent = place?.parentId ? teams.find((t) => t.id === place.parentId) : undefined;
  const parents = parentChoices(team.id, teams).map((t) => ({ id: t.id, label: [...t.ancestors, t.name].join(" › ") }));
  const start = teams.findIndex((t) => t.id === team.id);
  const below = start < 0 || !place ? [] : teams.slice(start + 1, start + 1 + place.descendantCount);

  return (
    <div className="space-y-5">
      <div>
        <Link href={paths.settingsTeams(orgId)} className="mb-2 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink">
          <BackIcon className="size-4" />
          כל הצוותים
        </Link>
        <h2 className="text-xl font-semibold break-words">{team.name}</h2>
      </div>

      {editable ? (
        <Card aria-labelledby="team-name-title">
          <CardHeader id="team-name-title" title="שם הצוות" />
          <CardBody>
            <RenameTeamForm orgId={orgId} team={team} />
          </CardBody>
        </Card>
      ) : null}

      <Card aria-labelledby="team-parent-title">
        <CardHeader id="team-parent-title" title="מבנה הצוותים" />
        <CardBody className="space-y-4">
          {editable ? (
            <TeamParentForm orgId={orgId} teamId={team.id} parentId={place?.parentId ?? null} parents={parents} />
          ) : (
            <p className="text-md">
              {parent ? (
                <>
                  צוות אב:{" "}
                  <TextLink href={paths.settingsTeam(orgId, parent.id)} className="font-medium">
                    {[...parent.ancestors, parent.name].join(" › ")}
                  </TextLink>
                </>
              ) : (
                "לצוות הזה אין צוות אב."
              )}
            </p>
          )}
          {below.length > 0 ? (
            <div>
              <h3 className="mb-1 font-medium">תתי-צוותים ({below.length})</h3>
              <p className="mb-2 text-sm text-ink-soft">
                מנהלי הצוות הזה רואים ועורכים גם את הרשומות של {below.length === 1 ? "תת-הצוות שלו" : "תתי-הצוותים שלו"}.
              </p>
              <ul className="space-y-1">
                {below.map((sub) => (
                  <li key={sub.id} className={treeIndent(sub.depth - (place?.depth ?? 0) - 1)}>
                    <TextLink href={paths.settingsTeam(orgId, sub.id)}>{sub.name}</TextLink>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-sm text-ink-soft">אין צוותים תחת הצוות הזה.</p>
          )}
        </CardBody>
      </Card>

      <Card aria-labelledby="team-members-title">
        <CardHeader id="team-members-title" title={`חברי הצוות (${team.members.length})`} />
        <TeamMembersList orgId={orgId} teamId={team.id} members={team.members} editable={editable} />
      </Card>

      {editable ? (
        <Card aria-labelledby="add-member-title">
          <CardHeader id="add-member-title" title="הוספת משתמש לצוות" />
          <CardBody>
            <AddTeamMemberForm key={team.members.length} orgId={orgId} teamId={team.id} candidates={candidates} />
          </CardBody>
        </Card>
      ) : null}

      {editable ? <DeleteTeamButton orgId={orgId} teamId={team.id} teamName={team.name} /> : null}
    </div>
  );
}
