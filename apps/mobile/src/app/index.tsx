import { StyleSheet, Text, View } from 'react-native'

export default function Start() {
  return (
    <View style={styles.page}>
      <Text>Pletyvo</Text>
    </View>
  )
}

const styles = StyleSheet.create({ page: { flex: 1, alignItems: 'center', justifyContent: 'center' } })
