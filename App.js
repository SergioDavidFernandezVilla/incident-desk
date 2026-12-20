import React, {useEffect,useRef,useState} from 'react';
import {Platform,Pressable,SafeAreaView,ScrollView,StyleSheet,Text,TextInput,View} from 'react-native';
import {openDatabaseAsync} from 'expo-sqlite';
import {randomUUID} from 'expo-crypto';
import {openWorkspace} from './sync.mjs';

const endpoint = process.env.EXPO_PUBLIC_API_URL ?? 'http://127.0.0.1:18765';
const defaultMessage = 'Changes are saved on this device.';
function withTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(()=>controller.abort(),4500);
  return fetch(url,{...options,signal:controller.signal}).finally(()=>clearTimeout(timer));
}

export default function App() {
  const work = useRef(null);
  const [rows,setRows]=useState([]);
  const [title,setTitle]=useState('');
  const [editing,setEditing]=useState(null);
  const [message,setMessage]=useState(defaultMessage);
  const [busy,setBusy]=useState(false);
  const [ready,setReady]=useState(false);
  useEffect(()=>{
    let live=true, db;
    async function start() {
      try {
        db=await openDatabaseAsync('incident-desk.db');
        if (!live) { await db.closeAsync(); return; }
        const workspace=await openWorkspace({
          exec:sql=>db.execAsync(sql), run:(sql,...p)=>db.runAsync(sql,...p),
          get:(sql,...p)=>db.getFirstAsync(sql,...p), all:(sql,...p)=>db.getAllAsync(sql,...p)
        },randomUUID);
        if (live) {
          work.current=workspace;
          setRows(await workspace.list());
          setReady(true);
        }
      } catch (error) {
        if (live) setMessage('Could not open the local database.');
        console.warn('Local database unavailable:',error.message);
      }
    }
    start();
    return ()=>{live=false; work.current=null; if (db) db.closeAsync().catch(()=>{});};
  },[]);
  async function attempt(fn) {
    if (!work.current) return;
    try { await fn(); setRows(await work.current.list()); } catch (e) { setMessage(e.message); }
  }
  async function synchronize() {
    if (busy || !work.current) return;
    const local=work.current;
    setBusy(true);setMessage('Synchronizing…');
    try {
      const result=await local.sync(endpoint,withTimeout);
      setMessage(result.conflicts ? `${result.conflicts} conflict(s) need your decision.` :
        `Sync complete · ${result.applied} change(s) sent.`);
    } catch(e) {
      setMessage(e.message.startsWith('Sync rejected') ? e.message : 'Could not connect. Pending changes remain on this device.');
    } finally {setBusy(false);setRows(await local.list());}
  }
  const queued=rows.filter(r=>r.opId && !r.conflict).length;
  const conflicts=rows.filter(r=>r.conflict).length;
  return <SafeAreaView style={s.screen}><ScrollView contentContainerStyle={s.wrap} keyboardShouldPersistTaps="handled">
    <View style={s.toolbar}><Text style={s.brand}>Incident Desk</Text>
      <Pressable accessibilityRole="button" onPress={synchronize} disabled={busy||!ready} style={s.action}>
        <Text style={s.actionText}>{busy?'Syncing…':'Sync now'}</Text>
      </Pressable></View>
    <Text style={s.caption} accessibilityLiveRegion="polite">{message}</Text>
    <View style={s.status}><Text style={s.label}>{queued} pending</Text><Text style={s.label}>{conflicts} conflicts</Text></View>
    <Text style={s.heading}>{editing?'Edit incident':'New incident'}</Text>
    <View style={s.form}><TextInput accessibilityLabel="Incident title" placeholder="e.g. Scanner offline at receiving"
        placeholderTextColor="#59717a" value={title} maxLength={160} onChangeText={setTitle} style={s.input}/>
      <Pressable accessibilityRole="button" disabled={!ready||busy||!title.trim()} onPress={()=>attempt(async()=>{
        await work.current.save({id:editing?.id,title,status:editing?.status ?? 'open'});
        setTitle('');setEditing(null);setMessage('Saved on this device.');
      })}><Text style={s.link}>{editing?'Save edit':'Add incident'}</Text></Pressable></View>
    <Text style={s.heading}>Incidents</Text>
    {!rows.length && <Text style={s.caption}>No incidents yet.</Text>}
    {rows.map(row=><View key={row.id} style={s.card}>
      <View style={s.toolbar}><Text style={s.title}>{row.title}</Text>
        <Text style={s.label}>{row.conflict?'Conflict':row.opId?'Pending':`Synced · v${row.version}`}</Text></View>
      <Text style={s.caption}>{row.status==='open'?'Open':'Resolved'}</Text>
      {row.conflict ? <View>
        <Text style={s.caption}>Server: {JSON.parse(row.conflict)?.title ?? 'No remote incident'}</Text>
        <View style={s.status}>
          <Pressable accessibilityRole="button" disabled={busy} onPress={()=>attempt(async()=>{await work.current.resolve(row.id,true);setMessage('Your edit is queued.');})}><Text style={s.link}>Keep mine</Text></Pressable>
          <Pressable accessibilityRole="button" disabled={busy} onPress={()=>attempt(async()=>{await work.current.resolve(row.id,false);setMessage('Server version accepted.');})}><Text style={s.link}>Use server</Text></Pressable>
        </View></View>
        : !row.attempted && <View style={s.status}>
          <Pressable accessibilityRole="button" disabled={busy} onPress={()=>{setTitle(row.title);setEditing(row);}}><Text style={s.link}>Edit</Text></Pressable>
          <Pressable accessibilityRole="button" disabled={busy} onPress={()=>attempt(async()=>{await work.current.save({...row,status:row.status==='open'?'resolved':'open'});setMessage('Saved on this device.');})}>
            <Text style={s.link}>{row.status==='open'?'Resolve':'Reopen'}</Text></Pressable>
        </View>}
    </View>)}
  </ScrollView></SafeAreaView>;
}

const s=StyleSheet.create({
  screen:{flex:1,backgroundColor:'#eef4f3',paddingTop:Platform.OS==='android'?36:0},
  wrap:{width:'100%',maxWidth:620,alignSelf:'center',padding:22,gap:14},
  toolbar:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},
  brand:{fontSize:30,fontWeight:'800',color:'#102d32'},heading:{fontSize:20,fontWeight:'700',color:'#102d32',marginTop:8},
  caption:{fontSize:14,color:'#35555a'},label:{fontSize:13,fontWeight:'600',color:'#25585c'},
  status:{flexDirection:'row',flexWrap:'wrap',gap:18,alignItems:'center'},
  action:{backgroundColor:'#005d54',borderRadius:10,paddingVertical:12,paddingHorizontal:13},
  actionText:{color:'#fff',fontWeight:'700'},link:{fontWeight:'700',color:'#005d54',paddingVertical:10},
  form:{padding:13,borderRadius:12,backgroundColor:'#fff',gap:7},
  input:{padding:12,minHeight:46,borderWidth:1,borderColor:'#8faea9',color:'#163236',borderRadius:8},
  card:{padding:14,gap:6,backgroundColor:'#fff',borderRadius:12,borderWidth:1,borderColor:'#bdd2ce'},
  title:{flex:1,fontSize:16,color:'#123034',fontWeight:'700'},
});
