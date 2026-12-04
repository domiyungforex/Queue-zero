"use server";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { clerkClient } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { requireBusinessManager,requireBusinessOwner } from "@/lib/business/membership";
import { createUserSupabaseClient } from "@/lib/db/server";
import { generatePairingCode, hashPairingCode } from "@/lib/notifications/gateway";
export type FormResult={ok:boolean;message:string};
const timezone=z.string().max(100).refine(v=>{try{new Intl.DateTimeFormat('en',{timeZone:v});return true}catch{return false}});
const locationSchema=z.object({id:z.uuid(),name:z.string().trim().min(1).max(160),address:z.string().trim().min(1).max(500),timezone,active:z.boolean()});
export async function saveLocation(_previous:FormResult,form:FormData):Promise<FormResult>{
 const m=await requireBusinessManager();const input=locationSchema.safeParse({id:form.get('id')||randomUUID(),name:form.get('name'),address:form.get('address'),timezone:form.get('timezone'),active:form.get('active')==='on'});
 if(!input.success)return {ok:false,message:'Enter a name, address and valid timezone.'};
 try{const db=await createUserSupabaseClient(),v=input.data;const {error}=await db.rpc('save_location',{p_business_id:m.businessId,p_location_id:v.id,p_name:v.name,p_address:v.address,p_timezone:v.timezone,p_active:v.active});if(error)throw new Error();revalidatePath('/dashboard','layout');return {ok:true,message:'Location saved.'}}catch(e){unstable_rethrow(e);return {ok:false,message:'Could not save this location. Check your access and try again.'}}
}
export async function saveBusiness(_previous:FormResult,form:FormData):Promise<FormResult>{
 const m=await requireBusinessOwner();const input=z.object({name:z.string().trim().min(1).max(160),industry:z.string().trim().min(1).max(100),timezone}).safeParse(Object.fromEntries(form));if(!input.success)return {ok:false,message:'Enter a business name, industry and valid timezone.'};
 try{const db=await createUserSupabaseClient();const {error}=await db.rpc('save_business',{p_business_id:m.businessId,p_name:input.data.name,p_industry:input.data.industry,p_timezone:input.data.timezone});if(error)throw new Error();revalidatePath('/dashboard','layout');return {ok:true,message:'Business details saved.'}}catch(e){unstable_rethrow(e);return {ok:false,message:'Could not save your business details. Please try again.'}}
}
export async function saveTeamMember(_previous:FormResult,form:FormData):Promise<FormResult>{
 const m=await requireBusinessManager();const parsed=z.object({email:z.email().max(254).optional(),userId:z.string().regex(/^user_[A-Za-z0-9]+$/).optional(),role:z.enum(['admin','manager','staff','viewer']),queueIds:z.array(z.uuid()).max(100),remove:z.boolean()}).safeParse({email:form.get('email')||undefined,userId:form.get('userId')||undefined,role:form.get('role'),queueIds:form.getAll('queueIds'),remove:form.get('remove')==='true'});
 if(!parsed.success)return {ok:false,message:'Enter a valid email, role and queue assignments.'};
 try{const v=parsed.data;let userId=v.userId;if(!v.remove){if(!v.email)return {ok:false,message:'Enter your teammate’s email.'};const client=await clerkClient();const users=await client.users.getUserList({emailAddress:[v.email],limit:1});const teammate=users.data[0];const verified=teammate?.emailAddresses.some(address=>address.emailAddress.toLowerCase()===v.email!.toLowerCase()&&address.verification?.status==='verified');userId=verified?teammate?.id:undefined;if(!userId)return {ok:false,message:'Ask this teammate to create a TuRnMaRk account and verify that email, then add them here.'}}
 if(!userId)return {ok:false,message:'Member unavailable.'};const db=await createUserSupabaseClient();const {error}=await db.rpc('save_staff',{p_business_id:m.businessId,p_user_id:userId,p_role:v.role as 'admin'|'staff',p_queue_ids:v.queueIds,p_remove:v.remove});if(error)throw new Error();revalidatePath('/dashboard/team');return {ok:true,message:v.remove?'Team access removed.':'Team member saved.'};
 }catch(e){unstable_rethrow(e);return {ok:false,message:'Could not update team access. Check your permissions and authentication configuration.'}}
}

export async function revokeTeamInvitation(_previous: FormResult, form: FormData): Promise<FormResult> {
  await requireBusinessManager();
  const parsed = z.object({ invitationId: z.uuid() }).safeParse({ invitationId: form.get("invitationId") });
  if (!parsed.success) return { ok: false, message: "Invalid invitation." };
  try {
    const db = await createUserSupabaseClient();
    const { error } = await db.rpc("institution_revoke_invitation", { p_invitation_id: parsed.data.invitationId });
    if (error) throw new Error();
    revalidatePath("/dashboard/team");
    return { ok: true, message: "Invitation revoked." };
  } catch (e) {
    unstable_rethrow(e);
    return { ok: false, message: "Could not revoke invitation." };
  }
}

export async function savePhoneAlerts(_previous:FormResult,form:FormData):Promise<FormResult>{
 const m=await requireBusinessManager();const input=z.object({smsOnCall:z.boolean()}).safeParse({smsOnCall:form.get('smsOnCall')==='on'});
 if(!input.success)return {ok:false,message:'Choose your phone alert settings and try again.'};
 try{const db=await createUserSupabaseClient();const {error}=await db.rpc('save_phone_alert_settings',{p_business_id:m.businessId,p_sms_on_call:input.data.smsOnCall});if(error)return {ok:false,message:error.code==='42501'?'You no longer have permission to change these settings.':'Could not save your phone alert settings. Please try again.'};revalidatePath('/dashboard/settings');return {ok:true,message:'Phone alert settings saved.'}}
 catch(e){unstable_rethrow(e);return {ok:false,message:'Could not save your phone alert settings. Please try again.'}}
}
export async function saveOrganizationMode(_previous:FormResult,form:FormData):Promise<FormResult>{
 const membership=await requireBusinessOwner();const mode=z.enum(['BUSINESS','SCHOOL','HYBRID']).safeParse(form.get('mode'));
 if(!mode.success)return {ok:false,message:'Choose how you will use TuRnMaRk.'};
 try{const db=await createUserSupabaseClient();const {error}=await db.rpc('set_organization_mode',{p_organization_id:membership.businessId,p_mode:mode.data});if(error)throw new Error();revalidatePath('/dashboard','layout');return {ok:true,message:'Workspace modules updated. Existing queues and records are preserved.'};}
 catch(error){unstable_rethrow(error);return {ok:false,message:'Could not update workspace modules. Please try again.'};}
}

export type GatewayPairingResult={ok:boolean;message:string;code?:string;expiresAt?:string};
export async function issueGatewayPairingCode(_previous:GatewayPairingResult):Promise<GatewayPairingResult>{
 const m=await requireBusinessManager();
 const code=generatePairingCode();
 try{const db=await createUserSupabaseClient();const {data,error}=await db.rpc('issue_gateway_pairing_code',{p_business_id:m.businessId,p_code_hash:hashPairingCode(code)});if(error||!data)return {ok:false,message:error?.code==='42501'?'You no longer have permission to pair a phone.':'Could not create a pairing code. Please try again.'};revalidatePath('/dashboard/settings');return {ok:true,message:'Pairing code created. Enter it in the Turnmark Gateway app, or let the phone scan the QR code.',code:`${code.slice(0,4)}-${code.slice(4)}`,expiresAt:data}}
 catch(e){unstable_rethrow(e);return {ok:false,message:'Could not create a pairing code. Please try again.'}}
}
export async function revokeGatewayDevice(_previous:FormResult,form:FormData):Promise<FormResult>{
 const m=await requireBusinessManager();const input=z.object({deviceId:z.string().min(1).max(100)}).safeParse({deviceId:form.get('deviceId')});
 if(!input.success)return {ok:false,message:'Choose a device to revoke.'};
 try{const db=await createUserSupabaseClient();const {error}=await db.rpc('revoke_gateway_device',{p_business_id:m.businessId,p_device_id:input.data.deviceId});if(error)return {ok:false,message:error.code==='42501'?'You no longer have permission to change gateway devices.':'Could not revoke this device. Please try again.'};revalidatePath('/dashboard/settings');return {ok:true,message:'Device revoked. Its credentials stop working immediately, and any job it was holding returns to the queue.'}}
 catch(e){unstable_rethrow(e);return {ok:false,message:'Could not revoke this device. Please try again.'}}
}
